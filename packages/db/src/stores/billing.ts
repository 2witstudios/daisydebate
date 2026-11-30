import { billingOperations } from '../billing-operations';
import { usageRecoveryOperations } from '../usage-recovery';
import { trialStandingReads } from '../trial-standing';
import type { AiAllowanceOptions } from '../usage-ledger';
import { resourcesOf } from '../resource-handles';
import type { DatabaseResources } from '../resources';
import { namedLaneOperations } from '../instrumented';

/**
 * Billing and usage recovery, through the control lane's bounded
 * transaction, and the member's own free-trial standing (ADR 0941).
 */
export const createBillingStore = (
  resources: DatabaseResources,
  {
    nextId,
    aiAllowance,
  }: {
    readonly nextId: () => string;
    /** The shared allowance policy; absent, every trial kind reads unavailable. */
    readonly aiAllowance?: AiAllowanceOptions | undefined;
  },
) => {
  const { bounded, lane, eventSink } = resourcesOf(resources);
  const run = bounded('control');
  return namedLaneOperations({
    ...usageRecoveryOperations(run),
    ...billingOperations({ run, nextId }),
    ...trialStandingReads({
      database: lane('control').database,
      allowance: aiAllowance,
      eventSink,
    }),
  });
};
export type BillingStore = ReturnType<typeof createBillingStore>;
export type { TrialStanding } from '../trial-standing';
export type {
  ClubSeatAnswer,
  ClubInvitationResendFacts,
  ClubSeatManagerCommand,
} from '../club-seat-commands';
export type { ClubSeatingRead } from '../club-seat-reads';
export type { ClubManagerAdmissionFacts } from '../club-manager-admission';
