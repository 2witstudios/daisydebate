import { assert, setupRitewayBun, test } from 'riteway/bun';
import { cleanupBounds, startCleanup } from '@daisy/protocol/billing';
import { createCleanupOverdue, overdueCleanupReport } from './cleanup-overdue';
setupRitewayBun();

const userId = 'u2b8ezx0ef3dbmfhhfmcqh1d',
  jobId = 'j'.repeat(24),
  beganAt = '2026-11-30T08:00:00.000Z',
  now = '2026-11-30T10:05:00.000Z';
const deleting = {
  version: 3,
  kind: 'deleting',
  jobId,
  retryAt: beganAt,
  claim: null,
} as const;

test('the oldest overdue closure cleanup, named by account and step (LAUNCH-15.3)', () => {
  assert({
    given:
      'one cleanup waiting on the customer delete, one never claimed, and none overdue',
    should:
      'name the account, the step, how long it has been owed and how many are overdue; and nothing when none is',
    actual: [
      overdueCleanupReport({
        overdue: 2,
        oldest: { userId, state: deleting, beganAt, now },
      }),
      overdueCleanupReport({
        overdue: 1,
        oldest: { userId, state: null, beganAt, now },
      })?.operation,
      overdueCleanupReport({ overdue: 0, oldest: null }),
    ],
    expected: [
      {
        operation: 'billing.cleanup.customer-delete',
        userId,
        oldestAgeMs: 125 * 60_000,
        pending: 2,
      },
      'billing.cleanup.purchases',
      null,
    ],
  });
});

test('each monitoring pass logs the overdue cleanup the store reads past its bound', async () => {
  const bounds: number[] = [];
  const logged: unknown[] = [];
  const scanning = startCleanup(jobId, beganAt);
  const overdue = createCleanupOverdue({
    store: {
      overdueCleanups: async (boundMs) => {
        bounds.push(boundMs);
        return {
          overdue: 1,
          oldest: { userId, state: scanning, beganAt, now },
        } as const;
      },
    },
    logger: { log: (...line) => void logged.push(line) },
  });
  await overdue.run();
  assert({
    given: 'one cleanup owed past the bound, still scanning purchases',
    should:
      'read with the protocol bound and log billing.cleanup.overdue naming it',
    actual: { bounds, logged },
    expected: {
      bounds: [cleanupBounds.overdueMs],
      logged: [
        [
          'billing.cleanup.overdue',
          {
            operation: 'billing.cleanup.purchases',
            userId,
            oldestAgeMs: 125 * 60_000,
            pending: 1,
          },
          'Closed-account Stripe cleanup is overdue',
        ],
      ],
    },
  });
});
