import { virtualClock } from '@daisy/clock/testing';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { fixedClock } from '@daisy/clock';
import type { Logger } from '@daisy/logger';
import {
  advanceCleanup,
  cleanupWork,
  startCleanup,
} from '@daisy/protocol/billing';
import { createApp } from '../../server/app';
import { startBillingCleanup } from './cleanup-worker';
import {
  configuredPrivacyJobVendors,
  genericPrivacyJobVendors,
  privacyJobPort,
} from '../account/data-rights/privacy-jobs';
import { authTestEnv } from '../auth/auth-server.test-support';
import { betaMessagingPolicy } from '../messaging/beta-policy';
import { inertWaits, manualWaits } from '../../lib/manual-waits.test-support';
setupRitewayBun();
const now = '2026-11-06T00:00:00.000Z',
  jobId = 'j'.repeat(24);
function build() {
  const app = createApp({
    waits: virtualClock(),
    env: {
      ...authTestEnv,
      DATABASE_URL: 'postgres://unit:unit@localhost:5432/unit',
      REDIS_URL: 'redis://localhost:6379',
      REDIS_NAMESPACE: 'billing-cleanup-unit',
      LOG_LEVEL: 'silent',
    },
    messagingPolicy: betaMessagingPolicy,
    clock: fixedClock(now),
    ids: { next: () => 'n'.repeat(24) },
    fetch: async () => {
      throw Error('Unexpected vendor transport');
    },
  });
  // Worker unit proofs must not inherit the app's asynchronous Redis alert tap.
  const logger: Logger = { log: () => undefined, child: () => logger };
  return { ...app, logger };
}
function claimed() {
  const initial = startCleanup(jobId, now);
  if (!initial) throw Error('Missing initial state');
  const result = advanceCleanup(
    initial,
    { kind: 'claim', claimId: 'c'.repeat(24) },
    { jobId, now, closed: true },
  );
  if (result.kind !== 'claimed') throw Error('Missing fixture claim');
  return {
    kind: 'claimed' as const,
    state: result.state,
    userId: 'u'.repeat(24),
    closedAt: '2026-11-05T00:00:00.000Z',
    work: cleanupWork(result.state)!,
    attempts: 0,
    facts: {
      route: { kind: 'absent' as const },
      effects: {
        mappedCustomers: 0,
        possiblePurchases: 0,
        retainedFinancialRoutes: 0,
        owedFinancialEffects: false,
      },
    },
  };
}

test('actual keyless scheduler separates Stripe closure from generic erase and drains both bounded schedules', async () => {
  const app = build(),
    due: unknown[] = [],
    owed: unknown[] = [],
    events: unknown[] = [],
    { waits, armed, tasks } = manualWaits();
  const store = app.database.billingCleanup('s'.repeat(24));
  let claims = 0,
    rechecks = 0,
    overdueReads = 0;
  const service = startBillingCleanup({
    wake: { subscribe: () => () => {} },
    app: {
      ...app,
      database: {
        ...app.database,
        billingCleanup: () => ({
          ...store,
          claim: async () => {
            claims++;
            return claimed();
          },
          record: async (_id, event) => {
            events.push(event);
            return 'complete';
          },
          rechecks: async () => {
            rechecks++;
            return { rows: [], next: null };
          },
          overdueCleanups: async () => {
            overdueReads++;
            return { overdue: 0, oldest: null };
          },
        }),
        duePrivacyJobs: async (input) => {
          due.push(input);
          return [{ id: jobId, vendor: 'stripe', attempts: 99 }];
        },
        owedPrivacyJobs: async (input) => {
          owed.push(input);
          return 0;
        },
      },
    },
    instanceId: 's'.repeat(24),
    fetch: Object.assign(
      async () => {
        throw Error('Keyless process attempted vendor I/O');
      },
      { preconnect() {} },
    ),
    waits,
  });
  await service.started;
  await tasks.get(1000)!();
  const before = {
    claims,
    rechecks,
    overdueReads,
    due: due.length,
    owed: owed.length,
  };
  const pending = [1000, 60000].filter((ms) => tasks.has(ms));
  await service.stop();
  // The waits a stop ended: armed before it, none after.
  const cleared = pending.filter((ms) => !tasks.has(ms));
  await tasks.get(1000)?.();
  await tasks.get(60000)?.();
  let genericRefused = false;
  try {
    privacyJobPort(app, 'stripe');
  } catch {
    genericRefused = true;
  }
  assert({
    given:
      'a keyless process with a free closed account and deliberately stale queue attempts',
    should:
      'use the real local fenced completion, isolate Stripe delivery and avoid minute health/revisit spam on each delivery tick or after stop',
    actual: {
      before,
      after: {
        claims,
        rechecks,
        overdueReads,
        due: due.length,
        owed: owed.length,
      },
      due,
      owed,
      kinds: events.map((event) => (event as { kind: string }).kind),
      cadences: [...new Set(armed)].sort((a, b) => a - b),
      cleared,
      genericIncludes: genericPrivacyJobVendors(app).includes('stripe'),
      configuredIncludes: configuredPrivacyJobVendors(app).includes('stripe'),
      genericRefused,
    },
    expected: {
      before: { claims: 2, rechecks: 1, overdueReads: 1, due: 2, owed: 1 },
      after: { claims: 2, rechecks: 1, overdueReads: 1, due: 2, owed: 1 },
      due: [
        { now, limit: 3, vendors: ['stripe'] },
        { now, limit: 3, vendors: ['stripe'] },
      ],
      owed: [{ vendors: ['stripe'] }],
      kinds: ['no-effects', 'no-effects'],
      cadences: [1000, 60000],
      cleared: [1000, 60000],
      genericIncludes: false,
      configuredIncludes: true,
      genericRefused: true,
    },
  });
});

test('actual scheduler reports private delivery failures while keeping subsequent accounts bounded and owed', async () => {
  const app = build(),
    signals: unknown[] = [],
    logs: unknown[] = [],
    claimedIds: string[] = [];
  const problem = Error(
    'Private invoice information must not enter log fields',
  );
  const store = app.database.billingCleanup('s'.repeat(24));
  const service = startBillingCleanup({
    wake: { subscribe: () => () => {} },
    app: {
      ...app,
      logger: {
        ...app.logger,
        log: (event, fields) => {
          logs.push({ event, fields });
        },
      },
      reporter: {
        capture: (error, context) => {
          signals.push({
            same: error === problem,
            route: context.route,
            errorCode: context.errorCode,
          });
        },
      },
      database: {
        ...app.database,
        billingCleanup: () => ({
          ...store,
          claim: async (id) => {
            claimedIds.push(id);
            throw problem;
          },
          rechecks: async () => ({ rows: [], next: null }),
          overdueCleanups: async () => ({ overdue: 0, oldest: null }),
        }),
        duePrivacyJobs: async () => [
          { id: jobId, vendor: 'stripe', attempts: 0 },
          { id: 'k'.repeat(24), vendor: 'stripe', attempts: 0 },
        ],
        owedPrivacyJobs: async () => 2,
      },
    },
    instanceId: 's'.repeat(24),
    fetch: Object.assign(
      async () => {
        throw Error('Unexpected vendor request');
      },
      { preconnect() {} },
    ),
    waits: inertWaits,
  });
  await service.started;
  await service.stop();
  assert({
    given:
      'two current accounts whose database admission fails with private details',
    should:
      'report both through scrubbed reporter routing, continue the bounded batch and never put exception details in structured fields',
    actual: {
      claimedIds,
      signals,
      failures: logs.filter(
        (value) =>
          (value as { event: string }).event === 'billing.cleanup.failed',
      ).length,
      leaked: JSON.stringify(logs).includes(problem.message),
    },
    expected: {
      claimedIds: [jobId, 'k'.repeat(24)],
      signals: [
        {
          same: true,
          route: 'billing.cleanup.delivery',
          errorCode: 'INTERNAL',
        },
        {
          same: true,
          route: 'billing.cleanup.delivery',
          errorCode: 'INTERNAL',
        },
      ],
      failures: 2,
      leaked: false,
    },
  });
});
