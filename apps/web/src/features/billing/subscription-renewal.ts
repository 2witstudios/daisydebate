import type {
  SubscriptionEvidence,
  SubscriptionPeriod,
  SubscriptionSettlement,
} from '@daisy/protocol/billing';

type PaidPeriod = Extract<SubscriptionSettlement, { kind: 'paid' }>;

/** What a plan's verified latest invoice says about a renewal. */
export type RenewalInvoice = {
  readonly id: string;
  readonly status: 'draft' | 'open' | 'paid' | 'uncollectible' | 'void' | null;
  readonly billingReason: string;
  readonly attempted: boolean;
  readonly attemptCount: number;
  readonly amountRemaining: number;
  /** It bills exactly the plan's own amount (Premium's price, a Club's seats). */
  readonly settlesPlan: boolean;
  readonly period: SubscriptionPeriod;
};

/**
 * One rule for Premium and Club plans alike: the settlement a subscription's
 * facts establish. A renewal is the adjacent `subscription_cycle` invoice
 * for the subscription's current item period, still owed in full:
 * - `renewal_due` while the subscription is active and Stripe has not tried
 *   to collect it (Stripe holds a renewal as a draft for about an hour, up to
 *   72 hours; LAUNCH-4.11);
 * - `renewal_failed` once the subscription is past due after a failed
 *   collection (DEC-364).
 * Anything else settles at the newest verified paid period.
 */
export function renewalSettlement(input: {
  readonly status: SubscriptionEvidence['lifecycle'];
  /** The subscription item's current period, as instants. */
  readonly itemPeriod: { readonly startsAt: string; readonly endsAt: string };
  readonly latest: RenewalInvoice | null;
  readonly paid: PaidPeriod | null;
}): SubscriptionSettlement {
  const { latest, paid } = input;
  if (!paid) return { kind: 'unpaid' };
  if (
    !latest ||
    latest.billingReason !== 'subscription_cycle' ||
    !latest.settlesPlan ||
    latest.amountRemaining <= 0 ||
    latest.period.startsAt !== paid.period.endsAt ||
    latest.period.startsAt !== input.itemPeriod.startsAt ||
    latest.period.endsAt !== input.itemPeriod.endsAt
  )
    return paid;
  const renewal = {
    invoiceId: latest.id,
    period: latest.period,
    previous: { invoiceId: paid.invoiceId, period: paid.period },
  };
  if (
    input.status === 'past_due' &&
    latest.status === 'open' &&
    latest.attempted &&
    latest.attemptCount > 0
  )
    return { kind: 'renewal_failed', ...renewal };
  if (
    input.status === 'active' &&
    (latest.status === 'draft' ||
      (latest.status === 'open' && !latest.attempted))
  )
    return { kind: 'renewal_due', ...renewal };
  return paid;
}
