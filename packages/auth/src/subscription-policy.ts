import { instantMs, tryAddMs, tryInstantMs } from '@daisy/clock/instant';
import type {
  EntitlementGrant,
  PremiumEntitlementKind,
} from '@daisy/protocol/entitlements';
import {
  paidThrough,
  type BillingAccess,
  type SubscriptionEvidence,
  type SubscriptionPeriod,
} from '@daisy/protocol/billing';

const graceMs = 7 * 24 * 60 * 60 * 1000;
const none = { kind: 'none' } as const;
const validPeriod = (period: SubscriptionPeriod) =>
  period.subscriptionId.length > 0 &&
  tryInstantMs(period.startsAt) !== undefined &&
  tryInstantMs(period.endsAt) !== undefined &&
  instantMs(period.startsAt) < instantMs(period.endsAt);

function paidAccess(period: SubscriptionPeriod, now: number): BillingAccess {
  return validPeriod(period) &&
    instantMs(period.startsAt) <= now &&
    now < instantMs(period.endsAt)
    ? { kind: 'paid', period }
    : none;
}

type VerifiedAccessPeriod =
  | { readonly kind: 'paid'; readonly period: SubscriptionPeriod }
  | {
      readonly kind: 'renewal';
      readonly renewal: 'due' | 'failed';
      readonly period: SubscriptionPeriod;
      readonly graceEndsAt: string;
    };

function renewalPeriod(
  settlement: Extract<
    SubscriptionEvidence['settlement'],
    { kind: 'renewal_due' | 'renewal_failed' }
  >,
): VerifiedAccessPeriod | null {
  const previous = settlement.previous.period;
  const renewal = settlement.period;
  if (
    !validPeriod(previous) ||
    !validPeriod(renewal) ||
    previous.subscriptionId !== renewal.subscriptionId ||
    instantMs(previous.endsAt) !== instantMs(renewal.startsAt)
  )
    return null;
  const graceEndsAt = tryAddMs(previous.endsAt, graceMs);
  return graceEndsAt === undefined
    ? null
    : {
        kind: 'renewal',
        renewal: settlement.kind === 'renewal_due' ? 'due' : 'failed',
        period: previous,
        graceEndsAt,
      };
}
/** The paid period alone, when a renewal's lifecycle gives it no grace. */
const previousPaid = (
  settlement: Extract<
    SubscriptionEvidence['settlement'],
    { kind: 'renewal_due' | 'renewal_failed' }
  >,
): VerifiedAccessPeriod | null =>
  validPeriod(settlement.previous.period)
    ? { kind: 'paid', period: settlement.previous.period }
    : null;
function verifiedAccessPeriod(
  evidence: SubscriptionEvidence,
): VerifiedAccessPeriod | null {
  if (!['active', 'past_due'].includes(evidence.lifecycle)) return null;
  const settlement = evidence.settlement;
  switch (settlement.kind) {
    case 'unpaid':
      return null;
    case 'paid':
      return validPeriod(settlement.period)
        ? { kind: 'paid', period: settlement.period }
        : null;
    // Stripe holds a renewal as a draft for about an hour (up to 72) before
    // collecting it; the subscription stays active. A due renewal keeps the
    // same grace a failed one does, bounded by the same seven days (LAUNCH-4.11).
    case 'renewal_due':
      return evidence.lifecycle === 'active'
        ? renewalPeriod(settlement)
        : previousPaid(settlement);
    case 'renewal_failed':
      return evidence.lifecycle === 'past_due'
        ? renewalPeriod(settlement)
        : previousPaid(settlement);
  }
}

/**
 * DEC-364: fixed renewal grace, no initial-payment or unsupported trial
 * access. The grace covers a renewal Stripe has not collected yet as well as
 * one whose collection failed (LAUNCH-4.11).
 */
export function subscriptionAccess(
  evidence: SubscriptionEvidence,
  instant: string,
): BillingAccess {
  const now = tryInstantMs(instant);
  const verified = verifiedAccessPeriod(evidence);
  if (now === undefined || !verified) return none;
  const paid = paidAccess(verified.period, now);
  if (paid.kind === 'paid') return paid;
  return verified.kind === 'renewal' &&
    instantMs(verified.period.endsAt) <= now &&
    now < instantMs(verified.graceEndsAt)
    ? {
        kind: 'grace',
        renewal: verified.renewal,
        period: verified.period,
        expiresAt: verified.graceEndsAt,
      }
    : none;
}

/**
 * How a subscription's Premium ended, for its member's own account of it.
 * `null` while it still gives access, before it starts, or when it never
 * gave any (an initial payment that never settled). `ran-out` is an active
 * or past-due subscription whose paid period, or DEC-364's grace after a
 * failed renewal, has passed: `at` is that exact instant. `closed` is a
 * subscription Stripe ended (cancelled, unpaid or expired) after a verified
 * payment: its Premium ended when Stripe ended it, or at `accessUntil` (the
 * paid-through instant, or the end of a renewal's seven days of grace) if
 * that came first.
 */
export type PremiumEnding =
  | { readonly kind: 'ran-out'; readonly at: string }
  | { readonly kind: 'closed'; readonly accessUntil: string };

/** The lifecycles in which Stripe has stopped a subscription for good, or stopped collecting it. */
const closedLifecycles: readonly string[] = [
  'canceled',
  'incomplete_expired',
  'unpaid',
];

export function premiumEnding(
  evidence: SubscriptionEvidence,
  instant: string,
): PremiumEnding | null {
  const now = tryInstantMs(instant);
  if (
    now === undefined ||
    subscriptionAccess(evidence, instant).kind !== 'none'
  )
    return null;
  const settlement = evidence.settlement;
  const paid = paidThrough(settlement)?.period ?? null;
  if (!paid || !validPeriod(paid) || now < instantMs(paid.startsAt))
    return null;
  // Paused, trialing and incomplete subscriptions can still resume: not ended.
  if (!['active', 'past_due', ...closedLifecycles].includes(evidence.lifecycle))
    return null;
  if (closedLifecycles.includes(evidence.lifecycle)) {
    const graceEnd =
      settlement.kind === 'paid' ? undefined : tryAddMs(paid.endsAt, graceMs);
    return { kind: 'closed', accessUntil: graceEnd ?? paid.endsAt };
  }
  const verified = verifiedAccessPeriod(evidence);
  if (!verified) return null;
  const at =
    verified.kind === 'renewal' ? verified.graceEndsAt : verified.period.endsAt;
  return instantMs(at) <= now ? { kind: 'ran-out', at } : null;
}

/** A new capability cannot silently become part of this price. */
const premiumCapabilities = {
  round_analysis: 'paid-and-grace',
  ai_rounds: 'paid-only',
  casual_ai_judge: 'paid-and-grace',
  casual_capture: 'paid-and-grace',
  recording_download: 'paid-and-grace',
} as const satisfies Record<
  PremiumEntitlementKind,
  'paid-and-grace' | 'paid-only'
>;

/** One Premium entitlement's verified window under a plan's evidence. */
export type PremiumGrantWindow = {
  readonly entitlement: PremiumEntitlementKind;
  readonly startsAt: string;
  readonly expiresAt: string;
};

/**
 * The Premium windows a plan's verified evidence funds: the paid period, and
 * through DEC-364's renewal grace for everything but bot Rounds. Shared by
 * personal Premium and Club seats (ADR 0148), which differ only in source.
 */
export function premiumGrantWindows(
  evidence: SubscriptionEvidence,
): readonly PremiumGrantWindow[] {
  const verified = verifiedAccessPeriod(evidence);
  if (!verified) return [];
  const keys = Object.keys(
    premiumCapabilities,
  ) as (keyof typeof premiumCapabilities)[];
  return keys.map((entitlement) => ({
    entitlement,
    startsAt: verified.period.startsAt,
    expiresAt:
      verified.kind === 'renewal' &&
      premiumCapabilities[entitlement] === 'paid-and-grace'
        ? verified.graceEndsAt
        : verified.period.endsAt,
  }));
}

/** Project known deadlines once; capability reads enforce them even without another observation. */
export function subscriptionGrants(
  evidence: SubscriptionEvidence,
): readonly EntitlementGrant[] {
  return premiumGrantWindows(evidence).map((window) => ({
    ...window,
    source: 'subscription',
  }));
}
