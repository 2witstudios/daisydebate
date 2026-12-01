import { expect } from 'bun:test';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  createProcessLimiter,
  createRateLimiter,
  retryAfterHeaders,
  withProcessFallback,
} from './rate-limit';

setupRitewayBun();

const fakeRedis = (
  decision: unknown = { allowed: true, retryAfterSeconds: 0 },
) => {
  const calls: Array<{ key: string; rule: unknown }> = [];
  return {
    calls,
    redis: {
      consumeRateLimit: async (key: string, rule: unknown) => {
        calls.push({ key, rule });
        if (decision instanceof Error) throw decision;
        return decision as { allowed: boolean; retryAfterSeconds: number };
      },
    },
  };
};

describe('createRateLimiter', () => {
  test('hashes untrusted identifiers into a valid key segment', async () => {
    const { redis, calls } = fakeRedis();
    const limiter = createRateLimiter(redis);
    await limiter.consume('203.0.113.9|/sign-in/magic-link|a@b.co', {
      windowSeconds: 60,
      max: 3,
    });
    assert({
      given: 'a raw key containing an IP, path and separators',
      should: 'pass a 64-hex SHA3-256 digest that carries none of the input',
      actual: {
        shape: /^[0-9a-f]{64}$/.test(calls[0]?.key ?? ''),
        leaksInput: (calls[0]?.key ?? '').includes('203'),
        rule: calls[0]?.rule,
      },
      expected: {
        shape: true,
        leaksInput: false,
        rule: { windowSeconds: 60, max: 3 },
      },
    });
  });

  test('is deterministic per identifier and distinct across identifiers', async () => {
    const { redis, calls } = fakeRedis();
    const limiter = createRateLimiter(redis);
    const rule = { windowSeconds: 60, max: 3 };
    await limiter.consume('a', rule);
    await limiter.consume('a', rule);
    await limiter.consume('b', rule);
    assert({
      given: 'repeated and different identifiers',
      should: 'map equal keys to equal digests only',
      actual: [
        calls[0]?.key === calls[1]?.key,
        calls[0]?.key === calls[2]?.key,
      ],
      expected: [true, false],
    });
  });

  test('passes the decision through', async () => {
    const { redis } = fakeRedis({ allowed: false, retryAfterSeconds: 42 });
    assert({
      given: 'a denied Redis decision',
      should: 'report denial with retry seconds',
      actual: await createRateLimiter(redis).consume('k', {
        windowSeconds: 60,
        max: 1,
      }),
      expected: { allowed: false, retryAfterSeconds: 42 },
    });
  });

  test('a Redis outage rejects instead of allowing or counting locally', async () => {
    const outage = new Error('redis down');
    const { redis } = fakeRedis(outage);
    const limiter = createRateLimiter(redis);
    await expect(
      limiter.consume('k', { windowSeconds: 60, max: 1 }),
    ).rejects.toBe(outage);
    await expect(
      limiter.consume('k', { windowSeconds: 60, max: 1 }),
    ).rejects.toBe(outage);
  });
});

test('retryAfterHeaders', () => {
  assert({
    given:
      'valid hints, invalid ones (NaN, negative), ones below the minimum or too large to print, and unusable fallbacks',
    should:
      'round a kept hint up, use a usable fallback, and otherwise omit the header',
    actual: [
      retryAfterHeaders(2.1),
      retryAfterHeaders(0.3, { minimum: 1, fallback: 60 }),
      retryAfterHeaders(Number.NaN),
      retryAfterHeaders(-1),
      retryAfterHeaders(0, { minimum: 1, fallback: 60 }),
      retryAfterHeaders(Infinity, { fallback: 60 }),
      retryAfterHeaders(1e21, { minimum: 1, fallback: 60 }),
      retryAfterHeaders(Number.MAX_VALUE),
      retryAfterHeaders(Number.NaN, { minimum: 1, fallback: 0 }),
      retryAfterHeaders(Number.NaN, { fallback: 1e21 }),
    ],
    expected: [
      { 'Retry-After': '3' },
      { 'Retry-After': '1' },
      {},
      {},
      { 'Retry-After': '60' },
      { 'Retry-After': '60' },
      { 'Retry-After': '60' },
      {},
      {},
      {},
    ],
  });
});

describe('createProcessLimiter (LAUNCH-8.8b)', () => {
  const rule = { windowSeconds: 10, max: 2 };
  test('the same fixed window, counted in this process', async () => {
    let now = 0;
    const limiter = createProcessLimiter({ nowMs: () => now });
    const decisions = [
      await limiter.consume('round-member:read:u1', rule),
      await limiter.consume('round-member:read:u1', rule),
      await limiter.consume('round-member:read:u1', rule),
      await limiter.consume('round-member:read:u2', rule),
    ];
    now = 9_000;
    const late = await limiter.consume('round-member:read:u1', rule);
    now = 10_000;
    const next = await limiter.consume('round-member:read:u1', rule);
    assert({
      given: 'three calls by one key and one by another in a window of two',
      should: 'refuse only the third, until its window ends, then count afresh',
      actual: [...decisions, late, next],
      expected: [
        { allowed: true, retryAfterSeconds: 0 },
        { allowed: true, retryAfterSeconds: 0 },
        { allowed: false, retryAfterSeconds: 10 },
        { allowed: true, retryAfterSeconds: 0 },
        { allowed: false, retryAfterSeconds: 1 },
        { allowed: true, retryAfterSeconds: 0 },
      ],
    });
  });

  test('bounded memory', async () => {
    const limiter = createProcessLimiter({ nowMs: () => 0, capacity: 2 });
    const one = { windowSeconds: 10, max: 1 };
    await limiter.consume('a', one);
    await limiter.consume('b', one);
    await limiter.consume('c', one);
    assert({
      given: 'more keys than its capacity',
      should: 'drop the window that started first, and only that one',
      actual: [
        (await limiter.consume('b', one)).allowed,
        (await limiter.consume('a', one)).allowed,
      ],
      expected: [false, true],
    });
  });
});

describe('withProcessFallback (LAUNCH-8.8b)', () => {
  const rule = { windowSeconds: 60, max: 1 };
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  test('while the shared limiter answers, while it cannot, and once it is back', async () => {
    const heard: boolean[] = [];
    let down = false;
    let sharedCalls = 0;
    const shared = {
      consume: async () => {
        sharedCalls += 1;
        if (down) throw new Error('Redis command timed out');
        return { allowed: false, retryAfterSeconds: 30 };
      },
    };
    const limiter = withProcessFallback({
      shared,
      local: createProcessLimiter({ nowMs: () => 0 }),
      degraded: (degraded) => heard.push(degraded),
    });
    const up = await limiter.consume('k', rule);
    down = true;
    const during = [];
    for (let call = 0; call < 3; call += 1) {
      during.push(await limiter.consume('k', rule));
      await turn();
    }
    down = false;
    const callsBeforeBack = sharedCalls;
    const back = [];
    for (let call = 0; call < 4; call += 1) {
      back.push((await limiter.consume('k', rule)).retryAfterSeconds);
      await turn();
    }
    assert({
      given: 'a shared limiter that answers, fails, then answers again',
      should:
        'take its answer, then count in this process at once (never unlimited) while probing it, and share again after three answers in a row, saying each change once',
      actual: {
        up,
        during,
        // Each call while degraded probed once, in the background.
        probes: sharedCalls - callsBeforeBack,
        back,
        heard,
      },
      expected: {
        up: { allowed: false, retryAfterSeconds: 30 },
        during: [
          { allowed: true, retryAfterSeconds: 0 },
          { allowed: false, retryAfterSeconds: 60 },
          { allowed: false, retryAfterSeconds: 60 },
        ],
        probes: 4,
        back: [60, 60, 60, 30],
        heard: [true, false],
      },
    });
  });

  test('a rule no limiter can count', async () => {
    const limiter = withProcessFallback({
      shared: {
        consume: async () => {
          throw new Error('Invalid rate limit rule');
        },
      },
      local: createProcessLimiter({ nowMs: () => 0 }),
      degraded: () => {},
    });
    assert({
      given: 'a zero-second window the shared limiter refuses',
      should: 'refuse it in this process too, never allowing without limit',
      actual: await limiter.consume('k', { windowSeconds: 0, max: 1 }).then(
        () => 'allowed',
        (error: Error) => error.message,
      ),
      expected: 'Invalid rate limit rule',
    });
  });
});
