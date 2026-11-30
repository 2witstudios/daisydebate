import { sha3Hex } from '@daisy/digest';
import { createAppError } from '@daisy/errors';

/** Fixed-window allowance one key may consume. */
export type RateRule = {
  readonly windowSeconds: number;
  readonly max: number;
};

/** Atomic multi-instance limiter contract, backed by @daisy/redis. */
export type RateLimiter = {
  readonly consume: (
    key: string,
    rule: RateRule,
  ) => Promise<{
    readonly allowed: boolean;
    readonly retryAfterSeconds: number;
  }>;
};

type ConsumingRedis = {
  readonly consumeRateLimit: RateLimiter['consume'];
};

/**
 * The application's one limiter over the existing @daisy/redis client,
 * composed once in `server/app.ts` for every feature that throttles. Untrusted
 * identifiers (IPs, paths, recipients) are hashed into a valid key segment;
 * a Redis outage rejects so callers fail closed. It has no local fallback;
 * only the Round's own budget counts in-process while Redis is down
 * (`withProcessFallback`, ADR 0973).
 */
export function createRateLimiter(redis: ConsumingRedis): RateLimiter {
  return {
    consume: (key, rule) => redis.consumeRateLimit(sha3Hex(key), rule),
  };
}

/** How many windows one process counts by itself at most; past it the oldest is dropped. */
const PROCESS_WINDOWS = 10_000;

/** A fixed-window rule a limiter can count: whole seconds and requests, at least one each. */
const countableRule = (rule: RateRule) =>
  Number.isSafeInteger(rule.windowSeconds) &&
  rule.windowSeconds >= 1 &&
  Number.isSafeInteger(rule.max) &&
  rule.max >= 1;

/**
 * A limiter that counts in this process alone, on injected time: the same
 * fixed-window rule as the shared one, never unlimited, and refusing a rule
 * it cannot count as the shared one does. Memory is bounded by `capacity`
 * windows; past it the window that started first is dropped, which can only
 * start that key's count again.
 */
export function createProcessLimiter(input: {
  readonly nowMs: () => number;
  readonly capacity?: number;
}): RateLimiter {
  const capacity = input.capacity ?? PROCESS_WINDOWS;
  // Insertion order is start order: a window restarts by being deleted and set again.
  const windows = new Map<string, { startedMs: number; count: number }>();
  return {
    consume: async (key, rule) => {
      if (!countableRule(rule)) throw new Error('Invalid rate limit rule');
      const windowMs = rule.windowSeconds * 1_000;
      const now = input.nowMs();
      const bucket = `${rule.windowSeconds}:${key}`;
      let window = windows.get(bucket);
      if (!window || now - window.startedMs >= windowMs) {
        windows.delete(bucket);
        if (windows.size >= capacity) {
          const [oldest] = windows.keys();
          if (oldest !== undefined) windows.delete(oldest);
        }
        window = { startedMs: now, count: 0 };
        windows.set(bucket, window);
      }
      window.count += 1;
      const allowed = window.count <= rule.max;
      return {
        allowed,
        retryAfterSeconds: allowed
          ? 0
          : Math.ceil((window.startedMs + windowMs - now) / 1_000),
      };
    },
  };
}

/** Shared answers in a row that end an outage, so a flapping Redis is said once. */
const RESTORED_AFTER_ANSWERS = 3;

/**
 * The shared limiter, or, while it cannot answer, `local` (LAUNCH-8.8b): a
 * budget that must keep a live Round's members reading and acting through a
 * Redis outage. Once the shared limiter fails, requests answer from `local`
 * at once, never waiting on Redis, while one shared consume at a time runs in
 * the background to tell when Redis is back; three answers in a row end the
 * outage. `degraded` hears each change, once. Only the Round's own routes
 * take it; every other route keeps the shared limiter and fails closed.
 */
export function withProcessFallback(input: {
  readonly shared: RateLimiter;
  readonly local: RateLimiter;
  readonly degraded: (degraded: boolean) => void;
}): RateLimiter {
  let degraded = false;
  let answersInARow = 0;
  let probing = false;
  const failed = () => {
    answersInARow = 0;
    if (degraded) return;
    degraded = true;
    input.degraded(true);
  };
  const answered = () => {
    answersInARow += 1;
    if (!degraded || answersInARow < RESTORED_AFTER_ANSWERS) return;
    degraded = false;
    input.degraded(false);
  };
  const probe = (key: string, rule: RateRule) => {
    if (probing) return;
    probing = true;
    void input.shared
      .consume(key, rule)
      .then(answered, failed)
      .finally(() => {
        probing = false;
      });
  };
  return {
    consume: async (key, rule) => {
      if (degraded) {
        probe(key, rule);
        return input.local.consume(key, rule);
      }
      try {
        return await input.shared.consume(key, rule);
      } catch {
        failed();
        return input.local.consume(key, rule);
      }
    },
  };
}

/**
 * The limiter is an injected boundary: a decision without a boolean verdict
 * is an outage, never an implicit allow and never a TypeError.
 */
export const readLimiterDecision = (decision: unknown) => {
  if (typeof decision !== 'object' || decision === null)
    throw new TypeError('Malformed limiter decision');
  const allowed: unknown = Reflect.get(decision, 'allowed');
  if (typeof allowed !== 'boolean')
    throw new TypeError('Malformed limiter decision');
  const retryAfterSeconds: unknown = Reflect.get(decision, 'retryAfterSeconds');
  return { allowed, retryAfterSeconds };
};

/**
 * A limiter's wait as a Retry-After header (RFC 9110 delay-seconds: plain
 * digits). A hint is kept when it is a finite, non-negative number whose
 * rounded-up whole seconds are a safe integer of at least `minimum`;
 * otherwise `fallback` is used, held to the same rule, and with neither the
 * header is omitted rather than advertising a made-up wait.
 */
export const retryAfterHeaders = (
  retryAfterSeconds: unknown,
  { minimum = 0, fallback }: { minimum?: number; fallback?: number } = {},
): Record<string, string> => {
  const usable = (value: unknown): number | null => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
      return null;
    const seconds = Math.ceil(value);
    return Number.isSafeInteger(seconds) && seconds >= minimum ? seconds : null;
  };
  const seconds = usable(retryAfterSeconds) ?? usable(fallback);
  return seconds === null ? {} : { 'Retry-After': String(seconds) };
};

/**
 * The single-bucket atomic-limit gate a route runs before its durable work:
 * consume one decision, fail closed with `INFRASTRUCTURE` on outage or a
 * malformed answer, and refuse with `RATE_LIMIT` when denied. Callers with
 * more than one bucket (auth's magic-link gate) use `readLimiterDecision`.
 */
export async function consumeOrThrow(
  limiter: RateLimiter,
  key: string,
  rule: RateRule,
): Promise<void> {
  let decision: { readonly allowed: boolean };
  try {
    decision = readLimiterDecision(await limiter.consume(key, rule));
  } catch (error) {
    throw createAppError('INFRASTRUCTURE', undefined, error);
  }
  if (!decision.allowed) throw createAppError('RATE_LIMIT');
}

/**
 * One multi-window rule: every window is its own fixed-window bucket under
 * `key`, and the first exhausted window refuses. Windows have distinct
 * lengths, so their keys never collide.
 */
export async function consumeWindowsOrThrow(
  limiter: RateLimiter,
  key: string,
  windows: readonly RateRule[],
): Promise<void> {
  for (const rule of windows)
    await consumeOrThrow(limiter, `${key}:${rule.windowSeconds}`, rule);
}
