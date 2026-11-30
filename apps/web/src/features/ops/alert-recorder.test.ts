import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { instantMs, fixedClock } from '@daisy/clock';
import {
  createAlertRecorder,
  withAlertRecording,
  type AlertRecorderRedis,
} from './alert-recorder';

setupRitewayBun();

type Call = { readonly op: string; readonly args: readonly unknown[] };

function fakeAlertRedis() {
  const calls: Call[] = [];
  const redis: AlertRecorderRedis = {
    markOccurrenceSince: async (key, value, ttl) => {
      calls.push({ op: 'markOccurrenceSince', args: [key, value, ttl] });
      return value;
    },
    incrementWithExpiry: async (key, ttl) => {
      calls.push({ op: 'incrementWithExpiry', args: [key, ttl] });
      return 1;
    },
    delete: async (key) => {
      calls.push({ op: 'delete', args: [key] });
    },
    setEphemeral: async (key, value, ttl) => {
      calls.push({ op: 'setEphemeral', args: [key, value, ttl] });
    },
  };
  return { redis, calls };
}

const NOW = '2026-09-25T12:00:00.000Z';

describe('createAlertRecorder (AUTH-7.7)', () => {
  test('marks storage unavailable on auth.session.unavailable', () => {
    const { redis, calls } = fakeAlertRedis();
    const recorder = createAlertRecorder({ redis, clock: fixedClock(NOW) });
    recorder.observe('auth.session.unavailable', { operation: 'x' });
    assert({
      given: 'a session storage unavailability event',
      should:
        'mark the storage occurrence, keeping since-time and re-arming the 3-minute bridging TTL',
      actual: calls,
      expected: [
        {
          op: 'markOccurrenceSince',
          args: ['alert-unavailable-storage', NOW, 180],
        },
      ],
    });
  });

  test('marks the limiter unavailable on auth.rate_limit.unavailable', () => {
    const { redis, calls } = fakeAlertRedis();
    const recorder = createAlertRecorder({ redis, clock: fixedClock(NOW) });
    recorder.observe('auth.rate_limit.unavailable', {});
    assert({
      given: 'a rate-limiter unavailability event',
      should:
        'mark the limiter occurrence, keeping since-time and re-arming the 3-minute bridging TTL',
      actual: calls,
      expected: [
        {
          op: 'markOccurrenceSince',
          args: ['alert-unavailable-limiter', NOW, 180],
        },
      ],
    });
  });

  test('increments consecutive mail failures on mail.failed, resets on mail.sent', () => {
    const { redis, calls } = fakeAlertRedis();
    const recorder = createAlertRecorder({ redis, clock: fixedClock(NOW) });
    recorder.observe('mail.failed', {});
    recorder.observe('mail.sent', {});
    assert({
      given: 'a delivery failure followed by a successful send',
      should: 'increment the bounded counter then delete it',
      actual: calls,
      expected: [
        {
          op: 'incrementWithExpiry',
          args: ['alert-mail-consecutive-failures', 3600],
        },
        { op: 'delete', args: ['alert-mail-consecutive-failures'] },
      ],
    });
  });

  test('records the last successful run only on retention.run.completed (ISSUE-1007)', () => {
    const { calls, redis } = fakeAlertRedis();
    const recorder = createAlertRecorder({ redis, clock: fixedClock(NOW) });
    recorder.observe('retention.run.completed', { deleted: 3 });
    assert({
      given: 'a retention run that succeeded on every target',
      should: 'set the durable marker with a long TTL',
      actual: calls,
      expected: [
        {
          op: 'setEphemeral',
          args: ['alert-retention-last-success', NOW, 2_592_000],
        },
      ],
    });
  });

  test('one target completing or failing leaves the retention marker alone', () => {
    const { calls, redis } = fakeAlertRedis();
    const recorder = createAlertRecorder({ redis, clock: fixedClock(NOW) });
    recorder.observe('retention.sweep.completed', {
      operation: 'retention.session',
      deleted: 3,
      batches: 1,
    });
    recorder.observe('retention.sweep.failed', {
      operation: 'retention.session',
    });
    assert({
      given: 'per-target events, which say nothing about the whole run',
      should: 'record nothing',
      actual: calls,
      expected: [],
    });
  });

  test('a healthy worker refreshes only its own marker', () => {
    const { calls, redis } = fakeAlertRedis();
    const recorder = createAlertRecorder({ redis, clock: fixedClock(NOW) });
    recorder.observe('worker.run.completed', { operation: 'privacy_jobs' });
    recorder.observe('worker.run.failed', { operation: 'privacy_jobs' });
    recorder.observe('worker.run.completed', { operation: 'not_a_worker' });
    assert({
      given: 'a healthy run, a failed run and an unknown name',
      should: 'write one marker, keyed by the worker',
      actual: calls,
      expected: [
        {
          op: 'setEphemeral',
          args: ['alert-worker-last-success-privacy_jobs', NOW, 2_592_000],
        },
      ],
    });
  });

  test('marks the oldest overdue closure cleanup by account and step (LAUNCH-15.3)', () => {
    const { calls, redis } = fakeAlertRedis();
    const recorder = createAlertRecorder({ redis, clock: fixedClock(NOW) });
    const overdue = {
      operation: 'billing.cleanup.refunds',
      userId: 'u2b8ezx0ef3dbmfhhfmcqh1d',
      oldestAgeMs: 7_300_000,
      pending: 1,
    };
    recorder.observe('billing.cleanup.overdue', overdue);
    recorder.observe('billing.cleanup.overdue', {
      ...overdue,
      operation: 'billing.cleanup.elsewhere',
    });
    recorder.observe('billing.cleanup.overdue', { ...overdue, pending: 0 });
    assert({
      given:
        'an overdue cleanup event, and two that name no step or none overdue',
      should:
        'write one short-lived marker naming the account, step, age and count',
      actual: calls,
      expected: [
        {
          op: 'setEphemeral',
          args: [
            'alert-billing-cleanup-overdue',
            JSON.stringify({
              userId: 'u2b8ezx0ef3dbmfhhfmcqh1d',
              step: 'refunds',
              oldestAgeMs: 7_300_000,
              pending: 1,
            }),
            300,
          ],
        },
      ],
    });
  });

  test('counts auth-operation http completions into the current minute bucket, 5xx separately', () => {
    const { redis, calls } = fakeAlertRedis();
    const recorder = createAlertRecorder({ redis, clock: fixedClock(NOW) });
    const bucket = Math.floor(instantMs(NOW) / 60_000);
    recorder.observe('http.request.completed', {
      operation: 'auth.request',
      status: 200,
    });
    recorder.observe('http.request.failed', {
      operation: 'auth.request',
      status: 503,
    });
    assert({
      given: 'a successful and a failed auth-operation request',
      should:
        'increment the total bucket for both and the 5xx bucket only for the failure',
      actual: calls,
      expected: [
        {
          op: 'incrementWithExpiry',
          args: [`alert-http-total-${bucket}`, 660],
        },
        {
          op: 'incrementWithExpiry',
          args: [`alert-http-total-${bucket}`, 660],
        },
        { op: 'incrementWithExpiry', args: [`alert-http-5xx-${bucket}`, 660] },
      ],
    });
  });

  test('counts shed work and network denials into their minute buckets, keyed by time only (ISSUE-220, AUTH-3.10)', () => {
    const { redis, calls } = fakeAlertRedis();
    const recorder = createAlertRecorder({ redis, clock: fixedClock(NOW) });
    const bucket = Math.floor(instantMs(NOW) / 60_000);
    recorder.observe('mail.shed', {
      operation: 'auth.after-response',
      pending: 68,
    });
    recorder.observe('auth.rate_limit.network_denied', { scope: 'ipv6_48' });
    recorder.observe('auth.rate_limit.network_denied', { scope: 'ipv4_24' });
    const increment = (key: string) => ({
      op: 'incrementWithExpiry',
      args: [`${key}-${bucket}`, 660],
    });
    assert({
      given:
        'one shed piece of work and two network denials of different scopes in one minute',
      should:
        'increment that minute’s shed bucket once and its network bucket twice, under the 11-minute bucket TTL, with no scope or network in the key',
      actual: calls,
      expected: [
        increment('alert-mail-shed'),
        increment('alert-network-denied'),
        increment('alert-network-denied'),
      ],
    });
  });

  test('ignores non-auth operations and completions without a numeric status', () => {
    const { redis, calls } = fakeAlertRedis();
    const recorder = createAlertRecorder({ redis, clock: fixedClock(NOW) });
    recorder.observe('http.request.completed', {
      operation: 'health.readiness',
      status: 200,
    });
    recorder.observe('http.request.completed', { operation: 'auth.request' });
    assert({
      given: 'a non-auth operation and an auth operation with no status field',
      should:
        'record nothing for either (bounded cardinality: only auth.* counted)',
      actual: calls,
      expected: [],
    });
  });

  test('ignores events outside the observed set', () => {
    const { redis, calls } = fakeAlertRedis();
    const recorder = createAlertRecorder({ redis, clock: fixedClock(NOW) });
    recorder.observe('auth.magic_link.verified', { operation: 'auth.request' });
    assert({
      given: 'an event this recorder does not track',
      should: 'touch Redis for nothing',
      actual: calls,
      expected: [],
    });
  });
});

describe('withAlertRecording (AUTH-7.7)', () => {
  test('feeds every logged event, including from children, to the recorder', () => {
    const observed: Array<{ event: string; fields: Record<string, unknown> }> =
      [];
    const logged: Array<{ event: string; fields: Record<string, unknown> }> =
      [];
    const baseLogger = {
      log: (event: string, fields: Record<string, unknown>) =>
        void logged.push({ event, fields }),
      child(fields: Record<string, unknown>) {
        return {
          log: (event: string, childFields: Record<string, unknown>) =>
            void logged.push({ event, fields: { ...fields, ...childFields } }),
          child: () => this,
        };
      },
    };
    const wrapped = withAlertRecording(baseLogger, {
      observe: (event, fields) => observed.push({ event, fields }),
    });
    wrapped.log('mail.failed', {}, 'msg');
    const child = wrapped.child({ requestId: 'r1' });
    child.log('retention.run.completed', { deleted: 1 }, 'msg');
    assert({
      given: 'a top-level log and a child log',
      should: 'observe both and still forward both to the wrapped logger',
      actual: {
        observedEvents: observed.map((entry) => entry.event),
        loggedEvents: logged.map((entry) => entry.event),
      },
      expected: {
        observedEvents: ['mail.failed', 'retention.run.completed'],
        loggedEvents: ['mail.failed', 'retention.run.completed'],
      },
    });
  });

  test('observes fields a child bound, as handleOperation binds operation (ISSUE-173)', () => {
    const observed: Array<Record<string, unknown>> = [];
    const logger = {
      log: () => {},
      child: () => logger,
    };
    const wrapped = withAlertRecording(logger, {
      observe: (_event, fields) => void observed.push(fields),
    });
    wrapped
      .child({ requestId: 'r1', operation: 'auth.request' })
      .child({ traceId: 't1' })
      .log('http.request.completed', { status: 429, durationMs: 3 }, 'msg');
    assert({
      given:
        'an HTTP completion logged by a grandchild whose ancestors bound the request and operation',
      should: 'observe the bound fields merged under the call fields',
      actual: observed,
      expected: [
        {
          requestId: 'r1',
          operation: 'auth.request',
          traceId: 't1',
          status: 429,
          durationMs: 3,
        },
      ],
    });
  });

  test('feeds each recorder exactly once per event', () => {
    const counts = { alerts: 0, metrics: 0 };
    const logger = { log: () => {}, child: () => logger };
    const wrapped = withAlertRecording(
      logger,
      { observe: () => void (counts.alerts += 1) },
      { observe: () => void (counts.metrics += 1) },
    );
    wrapped
      .child({ operation: 'auth.request' })
      .log('http.request.completed', { status: 200 }, 'msg');
    assert({
      given: 'one logged event and two recorders',
      should: 'observe it once in each',
      actual: counts,
      expected: { alerts: 1, metrics: 1 },
    });
  });
});
