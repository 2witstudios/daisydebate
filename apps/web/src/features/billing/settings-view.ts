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
  readonly seat: { readonly name: string; readonly manager: string } | null;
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
 * - `premium` (renewing, including the hour Stripe holds a renewal before
 *   collecting it), `cancelled` (renewal off, kept until `endsAt`) and
 *   `payment-due` (a failed renewal, in DEC-364's grace until
 *   `graceEndsAt`): the member's own subscription.
 * - `ended`: their own Premium has ended. `endedAt` is that instant: when its
 *   paid period or grace ran out, or when Stripe ended the subscription if
 *   that came first; null only before an observation records Stripe's end.
 * Nothing here grants anything.
 */
export const billingSettingsSchema = z.discriminatedUnion('plan', [
  z.strictObject({ plan: z.literal('free'), ...checkout, ...manage }),
  z.strictObject({
    plan: z.literal('ended'),
    endedAt: instant.nullable(),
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
      // period or grace ran out if that came first; undated while the
      // observation has not recorded Stripe's end.
      return source.endedAt === null
        ? null
        : instantMs(source.endedAt) < instantMs(ending.accessUntil)
          ? source.endedAt
          : ending.accessUntil;
  }
}

/** Display only: return-page claims and cached release flags never enter subscription authority. */
export function billingSettingsView(input: {
  readonly source: BillingSettingsSource;
  readonly configured: boolean;
  readonly purchaseVisible: boolean;
}): BillingSettings {
  const { source } = input;
  const manageAvailable = input.configured && source.hasCustomer;
  const checkoutAvailable =
    input.configured && input.purchaseVisible && source.purchaseAllowed;
  const access = source.evidence
    ? subscriptionAccess(source.evidence, source.now)
    : ({ kind: 'none' } as const);
  switch (access.kind) {
    case 'paid':
      return source.renewalOff
        ? {
            plan: 'cancelled',
            endsAt: access.period.endsAt,
            priceMinor: source.amountMinor,
            manageAvailable,
          }
        : {
            plan: 'premium',
            renewsAt: access.period.endsAt,
            priceMinor: source.amountMinor,
            manageAvailable,
          };
    case 'grace':
      // A renewal Stripe has not collected yet is Premium renewing on its
      // paid-through instant; a failed one is payment due (LAUNCH-4.11).
      return access.renewal === 'due'
        ? {
            plan: 'premium',
            renewsAt: access.period.endsAt,
            priceMinor: source.amountMinor,
            manageAvailable,
          }
        : {
            plan: 'payment-due',
            graceEndsAt: access.expiresAt,
            priceMinor: source.amountMinor,
            manageAvailable,
          };
    case 'none': {
      if (source.seat) return { plan: 'club-seat', club: source.seat };
      if (source.granted) return { plan: 'granted', manageAvailable };
      const ending = source.evidence
        ? premiumEnding(source.evidence, source.now)
        : null;
      return ending
        ? {
            plan: 'ended',
            endedAt: endedAt(ending, source),
            checkoutAvailable,
            manageAvailable,
          }
        : { plan: 'free', checkoutAvailable, manageAvailable };
    }
  }
}

/** Whether this state can start a new Checkout: only a member with no Premium. */
export const canBuyPremium = (settings: BillingSettings): boolean =>
  (settings.plan === 'free' || settings.plan === 'ended') &&
  settings.checkoutAvailable;

/**
 * Whether the viewer already has Premium, however it is paid for: their own
 * subscription (renewing, cancelled until its paid end, or payment due), beta
 * access or a club seat. Display only: it words an offer and grants nothing.
 */
export const holdsPremium = (settings: BillingSettings | null): boolean =>
  settings !== null && settings.plan !== 'free' && settings.plan !== 'ended';
