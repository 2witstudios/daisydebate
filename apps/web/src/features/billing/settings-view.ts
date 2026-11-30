import { z } from 'zod';
import {
  premiumEnding,
  subscriptionAccess,
  type PremiumEnding,
} from '@daisy/auth/authorization';
import { instantMs } from '@daisy/clock/instant';
import type { SubscriptionEvidence } from '@daisy/protocol/billing';

export type BillingSettingsSource = {
  readonly now: string;
  readonly evidence: SubscriptionEvidence | null;
  readonly hasCustomer: boolean;
  readonly purchaseAllowed: boolean;
  /** Premium from a current beta grant, with no subscription (ADR 0146). */
  readonly granted: boolean;
  /** From the same verified subscription observation; display only. */
  readonly renewalOff: boolean;
  readonly amountMinor: number | null;
  /** When Stripe ended the member's subscription, from the same observation; null while it runs. */
  readonly endedAt: string | null;
  /** The club whose current seat gives this person Premium (ADR 0148), if any. */
  readonly seat: {
    readonly id: string;
    readonly name: string;
    readonly manager: string;
  } | null;
};

const instant = z.iso.datetime();
const price = z.number().int().positive().nullable();
const checkout = { checkoutAvailable: z.boolean() };
const manage = { manageAvailable: z.boolean() };

/**
 * What the billing page shows: one state, carrying only its own facts. There
 * are no usage counters (PYL-10): only the plan, its price, and when it
 * renews or ends.
 * - `free`: no Premium, nothing ever paid.
 * - `granted`: Premium from beta access with nothing to pay.
 * - `club-seat`: Premium a club pays for (ADR 0148); a member who also pays
 *   for Premium themselves sees their own plan, which stays until they
 *   cancel it.
 * - `premium` (renewing on `renewsAt`), `renewing` (the period ended and
 *   Stripe is collecting the next: the hour it holds a renewal as a draft,
 *   LAUNCH-4.11, or the moments before that renewal is observed),
 *   `cancelled` (renewal off, kept until `endsAt`) and
 *   `payment-due` (a failed renewal, in DEC-364's grace until
 *   `graceEndsAt`): the member's own subscription.
 * - `ended`: their own Premium has ended. `endedAt` is that instant: when its
 *   paid period or grace ran out, or when Stripe ended the subscription if
 *   that came first (an unpaid subscription, which Stripe never ends, at
 *   its access running out); null while that instant is not yet known.
 *   `owed` while Stripe still holds the unpaid invoice (past due or unpaid).
 * Nothing here grants anything.
 */
export const billingSettingsSchema = z.discriminatedUnion('plan', [
  z.strictObject({ plan: z.literal('free'), ...checkout, ...manage }),
  z.strictObject({
    plan: z.literal('ended'),
    endedAt: instant.nullable(),
    /** Stripe still holds an unpaid invoice: paying it in the Portal is the way back. */
    owed: z.boolean(),
    ...checkout,
    ...manage,
  }),
  z.strictObject({ plan: z.literal('granted'), ...manage }),
  z.strictObject({
    plan: z.literal('club-seat'),
    club: z.strictObject({
      name: z.string().min(1).max(120),
      manager: z.string().min(1).max(120),
    }),
  }),
  z.strictObject({
    plan: z.literal('premium'),
    renewsAt: instant,
    priceMinor: price,
    ...manage,
  }),
  z.strictObject({
    plan: z.literal('renewing'),
    /** The paid period that just ended; Stripe is collecting the next. */
    periodEndedAt: instant,
    priceMinor: price,
    ...manage,
  }),
  z.strictObject({
    plan: z.literal('cancelled'),
    endsAt: instant,
    priceMinor: price,
    ...manage,
  }),
  z.strictObject({
    plan: z.literal('payment-due'),
    graceEndsAt: instant,
    priceMinor: price,
    ...manage,
  }),
]);
export type BillingSettings = z.infer<typeof billingSettingsSchema>;

/** When the member's own Premium ended, if the evidence holds the instant. */
function endedAt(
  ending: PremiumEnding,
  source: BillingSettingsSource,
): string | null {
  switch (ending.kind) {
    case 'ran-out':
      return ending.at;
    case 'closed':
      // Premium ended when Stripe ended the subscription, or when its paid
      // period or grace ran out if that came first. An unpaid subscription
      // has no Stripe end: its Premium ended when its access ran out, once
      // that has passed; before then the instant is not known.
      if (source.endedAt !== null)
        return instantMs(source.endedAt) < instantMs(ending.accessUntil)
          ? source.endedAt
          : ending.accessUntil;
      return instantMs(ending.accessUntil) <= instantMs(source.now)
        ? ending.accessUntil
        : null;
  }
}

/** Stripe renews an active subscription whose renewal Daisy has not observed yet: at most this long. */
const unobservedRenewalMs = 7 * 24 * 60 * 60 * 1000;

/**
 * An active, renewing subscription whose paid period has just ended before
 * Daisy observed Stripe's renewal invoice: Stripe renews it, so it reads as
 * renewing, for at most the grace a renewal has.
 */
const awaitingRenewal = (
  source: BillingSettingsSource,
  ending: PremiumEnding,
): ending is Extract<PremiumEnding, { kind: 'ran-out' }> =>
  ending.kind === 'ran-out' &&
  !source.renewalOff &&
  source.evidence?.lifecycle === 'active' &&
  source.evidence.settlement.kind === 'paid' &&
  instantMs(source.now) < instantMs(ending.at) + unobservedRenewalMs;

function planOf(input: {
  readonly source: BillingSettingsSource;
  readonly configured: boolean;
  readonly purchaseVisible: boolean;
}): BillingSettings {
  const { source } = input;
  const manageAvailable = input.configured && source.hasCustomer;
  const checkoutAvailable =
    input.configured && input.purchaseVisible && source.purchaseAllowed;
  const priceMinor = source.amountMinor;
  const access = source.evidence
    ? subscriptionAccess(source.evidence, source.now)
    : ({ kind: 'none' } as const);
  switch (access.kind) {
    case 'paid':
      return source.renewalOff
        ? {
            plan: 'cancelled',
            endsAt: access.period.endsAt,
            priceMinor,
            manageAvailable,
          }
        : {
            plan: 'premium',
            renewsAt: access.period.endsAt,
            priceMinor,
            manageAvailable,
          };
    case 'grace':
      // A renewal Stripe has not collected yet is renewing; a failed one is
      // payment due (LAUNCH-4.11).
      return access.renewal === 'due'
        ? {
            plan: 'renewing',
            periodEndedAt: access.period.endsAt,
            priceMinor,
            manageAvailable,
          }
        : {
            plan: 'payment-due',
            graceEndsAt: access.expiresAt,
            priceMinor,
            manageAvailable,
          };
    case 'none': {
      // Only what the seat panel shows: the club read also carries its id.
      if (source.seat)
        return {
          plan: 'club-seat',
          club: { name: source.seat.name, manager: source.seat.manager },
        };
      if (source.granted) return { plan: 'granted', manageAvailable };
      const ending = source.evidence
        ? premiumEnding(source.evidence, source.now)
        : null;
      if (!ending) return { plan: 'free', checkoutAvailable, manageAvailable };
      if (awaitingRenewal(source, ending))
        return {
          plan: 'renewing',
          periodEndedAt: ending.at,
          priceMinor,
          manageAvailable,
        };
      return {
        plan: 'ended',
        endedAt: endedAt(ending, source),
        owed:
          source.evidence?.lifecycle === 'past_due' ||
          source.evidence?.lifecycle === 'unpaid',
        checkoutAvailable,
        manageAvailable,
      };
    }
  }
}

/**
 * Display only: return-page claims and cached release flags never enter
 * subscription authority. The state is parsed before it leaves, so a fact
 * outside the contract fails the route closed rather than every reader.
 */
export const billingSettingsView = (input: {
  readonly source: BillingSettingsSource;
  readonly configured: boolean;
  readonly purchaseVisible: boolean;
}): BillingSettings => billingSettingsSchema.parse(planOf(input));

/** Whether this state can start a new Checkout: only a member with no Premium. */
export const canBuyPremium = (settings: BillingSettings): boolean =>
  (settings.plan === 'free' || settings.plan === 'ended') &&
  settings.checkoutAvailable;

/**
 * Whether the viewer already has Premium, however it is paid for: their own
 * subscription (renewing, renewal in progress, cancelled until its paid end,
 * or payment due), beta
 * access or a club seat. Display only: it words an offer and grants nothing.
 */
export const holdsPremium = (settings: BillingSettings | null): boolean =>
  settings !== null && settings.plan !== 'free' && settings.plan !== 'ended';

/** An ended plan whose last invoice Stripe still holds unpaid: the way back is paying it, not a new Checkout. */
export const owesLastInvoice = (settings: BillingSettings): boolean =>
  settings.plan === 'ended' && settings.owed;
