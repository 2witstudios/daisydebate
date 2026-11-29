import { tryInstantMs, instantMs } from '@daisy/clock/instant';
import type { EntitlementGrant } from '@daisy/protocol/entitlements';
import type {
  AllowanceDecision,
  AllowanceFacts,
  AllowanceRequest,
  BillingAccess,
  UsageKind,
  UsageSource,
} from '@daisy/protocol/billing';
import { allowanceDay, requestedUsageKinds } from '@daisy/protocol/billing';
import { subscriptionAccess } from './subscription-policy';
import { participantAccess } from './participant-access';
import type { AccountAuthorizationFact } from './authorization-facts';
import {
  allowanceCeilings,
  type AllowanceCeilings,
} from './allowance-ceilings';
import {
  currentEntitlementGrants,
  type EntitlementEvaluation,
} from './entitlement-validity';

type Policy = EntitlementEvaluation & {
  /** Tests may tighten the trusted ceilings; production uses the one config. */
  readonly ceilings?: AllowanceCeilings;
};
type Refusal = Extract<AllowanceDecision, { kind: 'refuse' }>;
type Reservation = {
  readonly kind: UsageKind;
  readonly source: UsageSource;
};
const refuse = (reason: Refusal['reason']): Refusal => ({
  kind: 'refuse',
  reason,
});

/** Identity comparison never uses reservation time or the current calendar month. */
function sameUsageSource(left: UsageSource, right: UsageSource): boolean {
  if (left.kind !== right.kind) return false;
  switch (left.kind) {
    case 'lifetime':
      return true;
    case 'beta':
      return (
        right.kind === 'beta' &&
        left.startsAt === right.startsAt &&
        left.endsAt === right.endsAt
      );
    case 'subscription':
      return (
        right.kind === 'subscription' &&
        left.subscriptionId === right.subscriptionId &&
        left.startsAt === right.startsAt &&
        left.endsAt === right.endsAt
      );
    case 'organization_seat':
      return (
        right.kind === 'organization_seat' &&
        left.organizationId === right.organizationId &&
        left.startsAt === right.startsAt &&
        left.endsAt === right.endsAt
      );
  }
}

const entitlementOf: Record<UsageKind, EntitlementGrant['entitlement']> = {
  ai_round: 'ai_rounds',
  casual_ai_judge: 'casual_ai_judge',
  round_analysis: 'round_analysis',
};
function sourceFor(
  access: BillingAccess,
  grants: readonly EntitlementGrant[],
  primary: UsageKind,
  now: number,
): UsageSource {
  if (access.kind !== 'none') return { kind: 'subscription', ...access.period };
  // A club seat (ADR 0148) funds use the member does not pay for themselves.
  const seat = grants.find(
    (grant) =>
      grant.source === 'organization_seat' &&
      grant.entitlement === entitlementOf[primary],
  );
  if (seat?.source === 'organization_seat')
    return {
      kind: 'organization_seat',
      organizationId: seat.organizationId,
      startsAt: seat.startsAt,
      endsAt: seat.expiresAt,
    };
  if (
    !grants.some(
      (grant) =>
        grant.source === 'beta' && grant.entitlement === entitlementOf[primary],
    )
  )
    return { kind: 'lifetime' };
  const date = new Date(now);
  return {
    kind: 'beta',
    startsAt: new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1),
    ).toISOString(),
    endsAt: new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1),
    ).toISOString(),
  };
}

/** Free is the lifetime source; a subscription, club seat or beta grant is Premium. */
export type AllowanceTier = 'free' | 'premium';
export type AllowanceVerdict = 'allow' | 'free-limit-reached' | 'abuse-ceiling';

/**
 * The whole quantity rule (PYL-10): a free account has its free trial of each
 * kind, ever (DEC-515); Premium is unlimited up to the per-day abuse ceiling. Counts enter
 * here and only the verdict leaves.
 */
export function allowanceVerdict(
  input: {
    readonly tier: AllowanceTier;
    readonly kind: UsageKind;
    readonly usedToday: number;
    readonly usedThisPeriod: number;
  },
  ceilings: AllowanceCeilings = allowanceCeilings,
): AllowanceVerdict {
  if (input.tier === 'free')
    return input.usedThisPeriod >= ceilings.freeTrial[input.kind]
      ? 'free-limit-reached'
      : 'allow';
  return input.usedToday >= ceilings.premiumPerDay[input.kind]
    ? 'abuse-ceiling'
    : 'allow';
}

const counts = (entries: readonly { readonly spent: number }[]) =>
  entries.every(
    (entry) => Number.isSafeInteger(entry.spent) && entry.spent >= 0,
  );
function validFacts(facts: AllowanceFacts, policy: Policy): boolean {
  return (
    tryInstantMs(policy.now) !== undefined &&
    counts(facts.usage) &&
    (facts.today === null || counts(facts.today.usage))
  );
}
/** A Premium source pays only for the kinds it holds a grant for. */
function holdsGrant(
  { kind, source }: Reservation,
  grants: readonly EntitlementGrant[],
): boolean {
  return (
    source.kind === 'lifetime' ||
    grants.some(
      (grant) =>
        grant.source === source.kind &&
        grant.entitlement === entitlementOf[kind],
    )
  );
}
/** The first refusing verdict across the bundle; a bundle admits whole or not at all. */
function bundleVerdict(
  facts: AllowanceFacts,
  reservations: readonly Reservation[],
  policy: Policy,
): AllowanceVerdict {
  const today =
    facts.today?.startsAt === allowanceDay(policy.now).startsAt
      ? facts.today.usage
      : [];
  const sum = (entries: readonly { kind: UsageKind; spent: number }[]) =>
    entries.reduce((total, entry) => total + entry.spent, 0);
  for (const { kind, source } of reservations) {
    const verdict = allowanceVerdict(
      {
        tier: source.kind === 'lifetime' ? 'free' : 'premium',
        kind,
        usedToday: sum(today.filter((entry) => entry.kind === kind)),
        usedThisPeriod: sum(
          facts.usage.filter(
            (entry) =>
              entry.kind === kind && sameUsageSource(entry.source, source),
          ),
        ),
      },
      policy.ceilings,
    );
    if (verdict !== 'allow') return verdict;
  }
  return 'allow';
}

export const canUseAiAllowance = (account: AccountAuthorizationFact | null) =>
  account?.member === true &&
  !account.erased &&
  account.actorId !== null &&
  participantAccess(account);
/**
 * One source selection and one all-or-nothing decision. The store serializes
 * this decision with ledger writes under the account fence. Feature capacity,
 * Round/seat authority and same-request recovery are independent gates.
 */
export function admitAllowance(
  account: AccountAuthorizationFact | null,
  facts: AllowanceFacts,
  request: AllowanceRequest,
  policy: Policy,
): AllowanceDecision {
  if (!canUseAiAllowance(account)) return refuse('not-eligible');
  if (!validFacts(facts, policy)) return refuse('invalid-facts');
  const now = instantMs(policy.now);
  const access = facts.billing
    ? subscriptionAccess(facts.billing, policy.now)
    : ({ kind: 'none' } as const);
  if (access.kind === 'grace' && request.kind === 'bot_debate')
    return refuse('renewal-grace');
  const grants = currentEntitlementGrants(facts.grants, policy);
  // Each kind takes its own source: a beta bot Round may carry the free
  // trial's AI judge (DEC-515), and the bundle still admits whole or not at all.
  const reservations = requestedUsageKinds(request).map((kind) => ({
    kind,
    source: sourceFor(access, grants, kind, now),
  }));
  if (!reservations.every((reservation) => holdsGrant(reservation, grants)))
    return refuse('not-eligible');
  const verdict = bundleVerdict(facts, reservations, policy);
  return verdict === 'allow'
    ? { kind: 'admit', reservations }
    : refuse(verdict);
}
