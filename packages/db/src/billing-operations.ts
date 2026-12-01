import { createBillingMember } from './billing-member';
import { createBillingEconomicsReader } from './billing-economics';
import type { BoundedTransaction } from './bounded-transaction';
import { currentWebTransaction } from './web-service-authority';
import { createBillingInbox } from './billing-inbox';
import { createBillingDiscovery } from './billing-discovery';
import { createBillingSubscriptionStaleness } from './billing-subscription-staleness';
import { createBillingSynchronization } from './billing-synchronization';
import { createBillingPurchaseRecovery } from './billing-purchase-recovery';
import { createBillingRefundActions } from './billing-refund-actions';
import { createBillingCleanup } from './billing-cleanup';
import { createClubSeats } from './club-seat-commands';
import { createClubSeatReads } from './club-seat-reads';
import { createClubManagerAdmission } from './club-manager-admission';
import type { ClubSeatGrantProjection } from './club-seat-grants';
import {
  createBillingPurchases,
  type BillingPurchasePolicies,
} from './billing-purchase-store';

type GrantProjections = Parameters<
  typeof createBillingSynchronization
>[0]['grants'];

/** HTTP receipt and scheduled repair share the same durable inbox/application adapters. */
export function billingOperations(input: {
  readonly run: BoundedTransaction;
  readonly nextId: () => string;
}) {
  return {
    billingSubscriptionStaleness(instanceId: string) {
      return createBillingSubscriptionStaleness(
        currentWebTransaction(input.run, instanceId),
      );
    },
    billingEconomics(instanceId: string) {
      return createBillingEconomicsReader({ run: input.run, instanceId });
    },
    billingMember(
      policies: Omit<Parameters<typeof createBillingMember>[0], 'run'>,
    ) {
      return createBillingMember({ run: input.run, ...policies });
    },
    billingCleanup(instanceId: string) {
      return createBillingCleanup({
        run: currentWebTransaction(input.run, instanceId),
        nextId: input.nextId,
      });
    },
    billingRefunds(instanceId: string) {
      return createBillingRefundActions({
        run: currentWebTransaction(input.run, instanceId),
        nextId: input.nextId,
      });
    },
    billingPurchases(policies: BillingPurchasePolicies) {
      return createBillingPurchases({ ...input, policies });
    },
    billingPurchaseRecovery(instanceId: string) {
      return createBillingPurchaseRecovery({
        run: currentWebTransaction(input.run, instanceId),
        nextId: input.nextId,
      });
    },
    receiveBillingReceipt: createBillingInbox(input),
    /** Club seat commands (ADR 0148); the seat projection comes from @daisy/auth. */
    clubSeats(grants: ClubSeatGrantProjection) {
      return createClubSeats({ ...input, grants });
    },
    clubSeatReads: createClubSeatReads(input),
    /** A paid club admits its waiting manager (ADR 0974). */
    clubManagerAdmission: createClubManagerAdmission(input),
    billingSynchronization(instanceId: string, grants: GrantProjections) {
      const run = currentWebTransaction(input.run, instanceId);
      return {
        ...createBillingDiscovery(run),
        ...createBillingSynchronization({ run, nextId: input.nextId, grants }),
        receive: createBillingInbox({ run, nextId: input.nextId }),
      };
    },
  };
}
