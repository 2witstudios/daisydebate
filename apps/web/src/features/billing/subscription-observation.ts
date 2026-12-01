import { instantMs } from '@daisy/clock';
import { z } from 'zod';
import {
  subscriptionEvidenceSchema,
  type SubscriptionEvidence,
  type SubscriptionPeriod,
} from '@daisy/protocol/billing';

import {
  identitySchema,
  subscriptionOwnerSchema,
  type SubscriptionOwner,
  subscriptionSchema,
  invoiceSchema,
  type BillingSubscriptionIdentity,
} from './subscription-vendor-facts';
export type { BillingSubscriptionIdentity } from './subscription-vendor-facts';
import type { ClubSubscriptionObservation } from './club-subscription-observation';
import { renewalSettlement } from './subscription-renewal';

type Invoice = z.infer<typeof invoiceSchema>;
type PaidPeriod = Extract<SubscriptionEvidence['settlement'], { kind: 'paid' }>;
export type SubscriptionObservation =
  | { readonly kind: 'refuse' }
  | {
      readonly kind: 'observed';
      readonly evidence: SubscriptionEvidence;
      readonly cancelAtPeriodEnd: boolean;
      readonly cancelAt: string | null;
      /** When Stripe ended the subscription; null while it runs. */
      readonly endedAt: string | null;
      /** The verified price the subscriber holds: current or grandfathered. */
      readonly amountMinor: number;
    };
const refuse = { kind: 'refuse' } as const;
const iso = (value: number) => new Date(value * 1000).toISOString();

function verifiedSubscription(
  identity: BillingSubscriptionIdentity,
  value: unknown,
) {
  const expected = identitySchema.safeParse(identity);
  if (!expected.success) return null;
  const { vendorSubscriptionId, customerId, priceId, mode } = expected.data;
  return readOwnedSubscription(
    { vendorSubscriptionId, customerId, priceId, mode },
    value,
  );
}

/** Original offer ownership remains available after local subscription/grant erasure. */
export function readOwnedSubscription(
  identity: SubscriptionOwner,
  value: unknown,
) {
  const expected = subscriptionOwnerSchema.safeParse(identity);
  const parsed = subscriptionSchema.safeParse(value);
  if (!expected.success || !parsed.success) return null;
  const sub = parsed.data;
  const item = sub.items.data[0]!;
  return sub.id === identity.vendorSubscriptionId &&
    sub.customer === identity.customerId &&
    sub.livemode === (identity.mode === 'live') &&
    item.price.livemode === sub.livemode &&
    item.price.id === identity.priceId
    ? sub
    : null;
}

/** Validate ownership before following any expandable vendor reference. */
export function subscriptionInvoiceReference(
  identity: BillingSubscriptionIdentity,
  value: unknown,
) {
  const sub = verifiedSubscription(identity, value);
  return sub ? { invoiceId: sub.latest_invoice } : null;
}

export function validBillingSubscriptionIdentity(
  identity: BillingSubscriptionIdentity,
) {
  return identitySchema.safeParse(identity).success;
}

function paidStatusIsCoherent(invoice: Invoice) {
  return (
    invoice.status !== 'paid' ||
    (invoice.amount_remaining === 0 &&
      invoice.status_transitions.paid_at !== null)
  );
}
function verifiedInvoice(
  value: unknown,
  identity: BillingSubscriptionIdentity,
  itemId: string,
): Invoice | null {
  const parsed = invoiceSchema.safeParse(value);
  if (!parsed.success) return null;
  const invoice = parsed.data;
  const line = invoice.lines.data[0]!;
  return invoice.customer === identity.customerId &&
    invoice.livemode === (identity.mode === 'live') &&
    line.livemode === invoice.livemode &&
    invoice.parent.subscription_details.subscription ===
      identity.vendorSubscriptionId &&
    line.parent.subscription_item_details.subscription ===
      identity.vendorSubscriptionId &&
    line.parent.subscription_item_details.subscription_item === itemId &&
    line.pricing.price_details.price === identity.priceId &&
    paidStatusIsCoherent(invoice)
    ? invoice
    : null;
}
function invoicePeriod(
  invoice: Invoice,
  subscriptionId: string,
): SubscriptionPeriod {
  const line = invoice.lines.data[0]!;
  return {
    subscriptionId,
    startsAt: iso(line.period.start),
    endsAt: iso(line.period.end),
  };
}
/** An invoice settles a period only for the subscription's own verified amount. */
function payment(
  invoice: Invoice | null,
  subscriptionId: string,
  amount: number,
): PaidPeriod | null {
  return invoice?.status === 'paid' && invoice.lines.data[0]!.amount === amount
    ? {
        kind: 'paid',
        invoiceId: invoice.id,
        period: invoicePeriod(invoice, subscriptionId),
      }
    : null;
}
function mostRecentPayment(
  current: PaidPeriod | null,
  previous: PaidPeriod | null,
) {
  if (!current) return previous;
  if (!previous) return current;
  return instantMs(current.period.endsAt) >= instantMs(previous.period.endsAt)
    ? current
    : previous;
}

type ObservationInput = {
  readonly identity: BillingSubscriptionIdentity;
  readonly subscription: unknown;
  readonly latestInvoice: unknown;
  readonly latestPaidInvoice: unknown;
};
type Subscription = z.infer<typeof subscriptionSchema>;
function optionalInvoice(
  value: unknown,
  identity: BillingSubscriptionIdentity,
  itemId: string,
) {
  if (value === null) return null;
  return verifiedInvoice(value, identity, itemId) ?? undefined;
}
function verifiedInvoices(input: ObservationInput, sub: Subscription) {
  const itemId = sub.items.data[0]!.id;
  const latest = optionalInvoice(input.latestInvoice, input.identity, itemId);
  const previous = optionalInvoice(
    input.latestPaidInvoice,
    input.identity,
    itemId,
  );
  if (latest === undefined || previous === undefined) return null;
  if (sub.latest_invoice !== (latest?.id ?? null)) return null;
  if (previous && previous.status !== 'paid') return null;
  return { latest, previous };
}
function observedSettlement(
  sub: Subscription,
  latest: Invoice | null,
  paid: PaidPeriod | null,
  subscriptionId: string,
): SubscriptionEvidence['settlement'] {
  const item = sub.items.data[0]!;
  return renewalSettlement({
    status: sub.status,
    itemPeriod: {
      startsAt: iso(item.current_period_start),
      endsAt: iso(item.current_period_end),
    },
    latest: latest && {
      id: latest.id,
      status: latest.status,
      billingReason: latest.billing_reason,
      attempted: latest.attempted,
      attemptCount: latest.attempt_count,
      amountRemaining: latest.amount_remaining,
      settlesPlan: latest.lines.data[0]!.amount === item.price.unit_amount,
      period: invoicePeriod(latest, subscriptionId),
    },
    paid,
  });
}

/**
 * The display terms stored beside verified evidence: renewal is off when the
 * subscription ends at its period end or on a set date (`cancel_at`), and the
 * price is the subscriber's own verified amount.
 */
export const observedTerms = (
  observed:
    | Extract<SubscriptionObservation, { kind: 'observed' }>
    | Extract<ClubSubscriptionObservation, { kind: 'observed' }>,
) => ({
  renewalOff: observed.cancelAtPeriodEnd || observed.cancelAt !== null,
  amountMinor: observed.amountMinor,
  seatCount: 'seatCount' in observed ? observed.seatCount : null,
  endedAt: 'endedAt' in observed ? observed.endedAt : null,
});

/** Strip vendor payloads to verified billing facts; never store customer/contact/card data. */
export function normalizeSubscriptionObservation(
  input: ObservationInput,
): SubscriptionObservation {
  const sub = verifiedSubscription(input.identity, input.subscription);
  if (!sub) return refuse;
  const invoices = verifiedInvoices(input, sub);
  if (!invoices) return refuse;
  const amount = sub.items.data[0]!.price.unit_amount;
  const paid = mostRecentPayment(
    payment(invoices.latest, input.identity.subscriptionId, amount),
    payment(invoices.previous, input.identity.subscriptionId, amount),
  );
  const evidence = subscriptionEvidenceSchema.safeParse({
    lifecycle: sub.status,
    settlement: observedSettlement(
      sub,
      invoices.latest,
      paid,
      input.identity.subscriptionId,
    ),
  });
  return evidence.success
    ? {
        kind: 'observed',
        evidence: evidence.data,
        cancelAtPeriodEnd: sub.cancel_at_period_end,
        cancelAt: sub.cancel_at === null ? null : iso(sub.cancel_at),
        endedAt: sub.ended_at === null ? null : iso(sub.ended_at),
        amountMinor: amount,
      }
    : refuse;
}
