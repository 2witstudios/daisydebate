import { instantMs } from '@daisy/clock';
import type { BillingStore } from '@daisy/db/stores/billing';
import type { Logger } from '@daisy/logger';
import { cleanupBounds, cleanupStep } from '@daisy/protocol/billing';

type Store = Pick<
  ReturnType<BillingStore['billingCleanup']>,
  'overdueCleanups'
>;
type Overdue = Awaited<ReturnType<Store['overdueCleanups']>>;

/**
 * The operator's line for closure cleanups still owed past their bound: the
 * oldest one's account and the step it is stuck on, how long its obligation
 * has been owed, and how many are overdue (LAUNCH-15.3). None when nothing is.
 */
export function overdueCleanupReport(read: Overdue) {
  if (read.oldest === null) return null;
  const step = cleanupStep(read.oldest.state);
  // A finished cleanup is never pending; a step is named or nothing is said.
  if (step === null) return null;
  return {
    operation: `billing.cleanup.${step}`,
    userId: read.oldest.userId,
    oldestAgeMs: Math.max(
      0,
      instantMs(read.oldest.now) - instantMs(read.oldest.beganAt),
    ),
    pending: read.overdue,
  } as const;
}

/** One read per monitoring pass; the alert recorder turns the event into the operator's alert. */
export function createCleanupOverdue(input: {
  readonly store: Store;
  readonly logger: Pick<Logger, 'log'>;
}) {
  return {
    async run() {
      const report = overdueCleanupReport(
        await input.store.overdueCleanups(cleanupBounds.overdueMs),
      );
      if (report)
        input.logger.log(
          'billing.cleanup.overdue',
          report,
          'Closed-account Stripe cleanup is overdue',
        );
    },
  };
}
