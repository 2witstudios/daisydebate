import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { secretConfigKeys } from '@daisy/config';
import { createLogger, loggableFields, type LogFields } from './index';

setupRitewayBun();

/** Emits one log call and returns the raw line and its parsed record. */
const emit = (fields: unknown, message = 'Request failed', child?: unknown) => {
  let output = '';
  const logger = createLogger({
    service: 'test',
    destination: { write: (text) => (output += text) },
  });
  const target = child === undefined ? logger : logger.child(child as never);
  target.log('request.unhandled', fields as LogFields, message);
  return {
    output,
    entry: JSON.parse(output) as Record<string, unknown>,
  };
};

const BASE_KEYS = [
  'appVersion',
  'event',
  'gitCommit',
  'level',
  'msg',
  'service',
  'time',
];

describe('structured logging: field allowlist (ADR 0019)', () => {
  test('a secret config key never reaches the log, wherever it is placed', () => {
    for (const key of secretConfigKeys) {
      const value = `sk-${key}-unlogged-value`;
      const { output } = emit(
        {
          [key]: value,
          nested: { [key]: value },
          err: { message: 'failed', cause: { [key]: value } },
          pairs: [[key, value]],
        },
        `Failed with ${key} ${value}`,
        { [key]: value },
      );
      assert({
        given: `${key} (derived from @daisy/config's secret fields) at the top level, nested, in an error cause, in pairs, in a child and in the message`,
        should: 'never appear in the emitted log line',
        actual: output.includes(value),
        expected: false,
      });
    }
  });

  test('every shape the post-merge probe leaked is refused', () => {
    const secret = 'S3CRET-probe-value';
    const probes: ReadonlyArray<readonly [string, unknown, string?]> = [
      ['privateKey', { privateKey: secret }],
      ['credential', { credential: secret }],
      ['session', { session: { token: secret } }],
      ['code', { code: secret }],
      ['connectionString', { connectionString: `postgres://u:${secret}@h/db` }],
      ['svix-signature', { 'svix-signature': `v1,${secret}` }],
      ['a Bearer header value', { header: `Bearer ${secret}` }],
      ['a postgres URL password', { url: `postgres://u:${secret}@h/db` }],
      [
        'a URL inside a sentence',
        { detail: `open https://x.example/?token=${secret} now` },
      ],
      ['header pairs in arrays', { headers: [['set-cookie', secret]] }],
      [
        'an Error whose message holds a credential URL',
        { err: new Error(`dial redis://:${secret}@h:6379 failed`) },
      ],
      ['the message argument', {}, `Token is ${secret}`],
      [
        'a Bearer value under an allowlisted code field',
        { operation: `Bearer ${secret}` },
      ],
      [
        'a credential URL under an allowlisted path field',
        { path: `postgres://u:${secret}@h/db` },
      ],
      [
        'a query token under an allowlisted route field',
        { route: `/auth/confirm?token=${secret}` },
      ],
      [
        'a credential URL under an allowlisted id field',
        { requestId: `redis://:${secret}@h` },
      ],
    ];
    for (const [shape, fields, message] of probes) {
      const { output } = emit(fields, message);
      assert({
        given: shape,
        should: 'leave the secret out of the emitted line',
        actual: output.includes(secret),
        expected: false,
      });
    }
  });

  test('admits every allowlisted field of its declared kind verbatim', () => {
    const fields = {
      operation: 'auth.confirm_email.submit',
      errorCode: 'RATE_LIMIT',
      source: 'better-auth',
      sourceLevel: 'warn',
      closeReason: 'auth_failed',
      cause: 'hello_timeout',
      invariantId: 'INV-7',
      requestId: 'req_abcdefgh-1234',
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      userId: 'tz4a98xxat96iws9zmbrgj3a',
      actorId: 'actrtz4a98xxat96iws9zmbr',
      providerMessageId: '49a3999c-0ce1-4ea6-ab68-afcd6dc2e794',
      roundId: 'r'.repeat(24),
      sessionId: 's'.repeat(24),
      route: '/api/auth/[...all]',
      path: '/sign-in/magic-link',
      clientIdHash: 'a'.repeat(64),
      durationMs: 12,
      steps: 3,
      toolCalls: 2,
      status: 429,
      silentClips: 2,
      audibleClips: 1,
      port: 3000,
      nodeIndex: 3000,
      deleted: 0,
      batches: 3,
      closeCode: 4001,
      deliverySeqLagEstimate: 42,
      retained: 5,
      running: 2,
      topics: 3,
      oldestAgeMs: 1500,
      pending: 68,
      stalenessTargetMs: 900000,
      scanStartedAtMs: 1,
      sampledAtMs: 1,
      scanDurationMs: 1,
      scanPages: 1,
      scanBudgetMs: 1,
      oldestRevisionRequestAgeMs: 1200000,
      oldestObservedAgeMs: 300000,
      claimed: 1,
      settled: 5,
      unconfirmed: 2,
      scanned: 8,
      failed: 2,
      windows: 2,
      captureStartMs: 115,
      scope: 'ipv6_48',
      purpose: 'beta-access',
      lane: 'competitive',
      mover: 'tick',
      dueAtMs: 1_000,
      appliedAtMs: 1_400,
      vendorCalls: 3,
      vendorMs: 90,
      vendorCallsOutsidePasses: 2,
      permissionWrites: 1,
      connections: 10,
      samples: 20,
      activeSum: 30,
      activeMax: 4,
      waitingSum: 0,
      waitingMax: 0,
      holds: 12,
      maxMs: 40,
      p95Ms: 25,
      waits: 1,
    };
    const { entry } = emit(
      fields,
      'Session store unavailable; request refused',
    );
    const rest = Object.fromEntries(
      Object.entries(entry).filter(
        ([key]) => key !== 'time' && key !== 'level',
      ),
    );
    assert({
      given: 'one value of the right kind for every allowlisted field',
      should: 'emit each unchanged, beside the base fields and message',
      actual: rest,
      expected: {
        service: 'test',
        appVersion: 'development',
        gitCommit: 'unknown',
        ...fields,
        event: 'request.unhandled',
        msg: 'Session store unavailable; request refused',
      },
    });
    assert({
      given: 'the allowlist',
      should: 'be exactly the fields exercised above',
      actual: Object.keys(loggableFields).sort(),
      expected: Object.keys(fields).sort(),
    });
  });

  test('drops fields off the allowlist or of the wrong kind', () => {
    const { entry } = emit({
      operation: 'auth.request',
      userEmail: 'player@daisy.example.com',
      durationMs: -1,
      status: '200',
      requestId: { id: 'nested' },
      traceId: undefined,
    });
    assert({
      given: 'an unlisted field, and listed fields with values of another kind',
      should: 'emit only the admitted field',
      actual: Object.keys(entry).sort(),
      expected: [...BASE_KEYS, 'operation'].sort(),
    });
  });

  test('a route or path field admits only a listed route pattern (ISSUE-832)', () => {
    const kept = (value: string) =>
      Object.hasOwn(emit({ route: value, path: value }).entry, 'path');
    assert({
      given:
        'listed patterns, and concrete URLs naming a member, a Round or a token',
      should: 'keep the patterns and leave every concrete URL out',
      actual: [
        '/reset-password/:token',
        '/profile/[username]',
        '/profile/alice',
        '/rounds/tz4a98xxat96iws9zmbrgj3a',
        '/reset-password/abc123',
      ].map(kept),
      expected: [true, true, false, false, false],
    });
  });

  test('a message that is not fixed prose is replaced', () => {
    const { entry } = emit({}, 'Dial https://h.example/x failed');
    assert({
      given: 'a message carrying a URL',
      should: 'emit a placeholder instead of the message',
      actual: entry.msg,
      expected: '[REDACTED]',
    });
  });
});

describe('structured logging: hostile field values never break a log call', () => {
  test('a very deep structure', () => {
    let deep: Record<string, unknown> = { operation: 'leaf' };
    for (let index = 0; index < 50_000; index += 1)
      deep = { nested: deep, operation: deep };
    const { entry } = emit({ ...deep, errorCode: 'INTERNAL' });
    assert({
      given: 'fields 50,000 levels deep, under listed and unlisted names',
      should: 'log without throwing, keeping the admitted field',
      actual: entry.errorCode,
      expected: 'INTERNAL',
    });
  });

  test('getters and proxies that throw', () => {
    const getters = Object.defineProperties(
      {},
      {
        operation: {
          enumerable: true,
          get: () => {
            throw new Error('getter');
          },
        },
        other: {
          enumerable: true,
          get: () => {
            throw new Error('getter');
          },
        },
        errorCode: { enumerable: true, value: 'INTERNAL' },
      },
    );
    const trap = () => {
      throw new Error('trap');
    };
    const proxy = new Proxy(
      {},
      { ownKeys: trap, get: trap, getOwnPropertyDescriptor: trap, has: trap },
    );
    const withGetters = emit(getters, 'Request failed', proxy);
    const withProxy = emit(proxy);
    assert({
      given:
        'fields whose getters throw, and a child and fields that are throwing proxies',
      should:
        'log without throwing, keeping the plain field and leaving the accessors out',
      actual: {
        errorCode: withGetters.entry.errorCode,
        operation: 'operation' in withGetters.entry,
        proxyEvent: withProxy.entry.event,
      },
      expected: {
        errorCode: 'INTERNAL',
        operation: false,
        proxyEvent: 'request.unhandled',
      },
    });
  });

  test('a shared, non-circular reference', () => {
    const shared = { id: 'shared' };
    const { output, entry } = emit({
      first: shared,
      second: shared,
      operation: 'auth.request',
    });
    assert({
      given: 'one object referenced by two fields',
      should: 'treat both the same, never logging the second as [REDACTED]',
      actual: {
        redacted: output.includes('[REDACTED]'),
        operation: entry.operation,
      },
      expected: { redacted: false, operation: 'auth.request' },
    });
  });

  test('a circular structure', () => {
    const circular: Record<string, unknown> = { operation: 'auth.request' };
    circular.self = circular;
    const { entry } = emit(circular);
    assert({
      given: 'fields that refer to themselves',
      should: 'log without looping, keeping the admitted field',
      actual: entry.operation,
      expected: 'auth.request',
    });
  });
});
