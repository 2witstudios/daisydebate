import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createAppError } from '@daisy/errors';
import { billingCleanupSchema } from '@daisy/protocol/billing';
import type { BoundedTransaction } from './bounded-transaction';
import { readDatabaseTime } from './database-clock';
import { parsedColumn } from './raw-rows';
import { privacyJobs } from './schema/privacy-jobs';

/**
 * Closure cleanups still owed past `boundMs` from when their current
 * obligation began (`created_at`, which every rotation resets), by the
 * database's clock: how many, and the oldest with its account and state
 * (LAUNCH-15.3). Read-only; it never claims or changes a job.
 */
export function createBillingCleanupOverdue(input: {
  readonly run: BoundedTransaction;
}) {
  return {
    overdueCleanups(boundMs: number) {
      if (!Number.isSafeInteger(boundMs) || boundMs <= 0)
        throw createAppError('VALIDATION');
      return input.run(async (tx) => {
        const now = await readDatabaseTime(tx);
        const before = new Date(now.getTime() - boundMs);
        const rows = await tx
          .select({
            overdue: parsedColumn(
              z.int().positive(),
              sql`count(*) over ()::int`,
            ),
            userId: privacyJobs.subjectRef,
            state: privacyJobs.billingCleanup,
            beganAt: privacyJobs.createdAt,
          })
          .from(privacyJobs)
          .where(
            and(
              eq(privacyJobs.vendor, 'stripe'),
              eq(privacyJobs.status, 'pending'),
              lte(privacyJobs.createdAt, before),
            ),
          )
          .orderBy(asc(privacyJobs.createdAt), asc(privacyJobs.id))
          .limit(1);
        const [oldest] = rows;
        if (!oldest) return { overdue: 0, oldest: null } as const;
        return {
          overdue: oldest.overdue,
          oldest: {
            userId: oldest.userId,
            state:
              oldest.state === null
                ? null
                : billingCleanupSchema.parse(oldest.state),
            beganAt: oldest.beganAt.toISOString(),
            now: now.toISOString(),
          },
        } as const;
      });
    },
  };
}
