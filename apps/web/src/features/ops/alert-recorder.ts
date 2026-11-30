import { nowMs, instantMs } from '@daisy/clock';
import type { Clock } from '@daisy/clock';
import type { LogFields, Logger } from '@daisy/logger';
import {
  BILLING_CLEANUP_OVERDUE_KEY,
  overdueCleanupMarkSchema,
  workerSuccessKey,
} from './alert-state';
import { isScheduledWorker } from './scheduled-worker';

const MINUTE_MS = 60_000;
/** Bridges the 2-minute unavailability threshold across gaps between failures without pinning the incident's start to the most recent one. Re-armed on every occurrence (markOccurrenceSince), so a continuous outage never lets the since-time lapse. */
const UNAVAILABLE_MARK_TTL_SECONDS = 180;
/** A quiet hour resets the consecutive-failure count; no legitimate retry cadence needs longer. */
const DELIVERY_FAILURE_WINDOW_SECONDS = 60 * 60;
/** How long a retention run's or worker's success marker lasts. Long-lived on purpose: refreshed only by an actual success, so a multi-hour outage stays visible (ADR 0042, ADR 0101). */
const SUCCESS_MARKER_TTL_SECONDS = 30 * 24 * 60 * 60;
/** The billing cleanup reports an overdue cleanup every minute; a few silent minutes mean none is overdue. */
const OVERDUE_MARK_TTL_SECONDS = 5 * 60;
/** Outlives the 10-minute read windows `alert-state.ts` sums over. */
const HTTP_BUCKET_TTL_SECONDS = 11 * 60;

/** The current one-minute bucket `alert-state.ts` sums trailing windows of. */
const minuteBucket = (clock: Clock) => Math.floor(nowMs(clock) / MINUTE_MS);

export type AlertRecorderRedis = {
  readonly markOccurrenceSince: (
    key: string,
    value: string,
    ttlSeconds: number,
  ) => Promise<string>;
  readonly incrementWithExpiry: (
    key: string,
    ttlSeconds: number,
  ) => Promise<number>;
  readonly delete: (key: string) => Promise<void>;
  readonly setEphemeral: (
    key: string,
    value: string,
    ttlSeconds: number,
  ) => Promise<void>;
};

/** Never lets alert bookkeeping surface an error to the event it observed. */
const swallow = (promise: Promise<unknown>): void => {
  void promise.catch(() => {});
};

/**
 * The two HTTP lifecycle events, scoped to `auth.*` operations with a
 * numeric `status` (bounded cardinality: a small, known operation-name
 * set, never a raw path or identifier).
 */
const recordHttpOutcome = (
  redis: AlertRecorderRedis,
  clock: Clock,
  fields: Readonly<Record<string, unknown>>,
): void => {
  const { operation, status } = fields;
  if (typeof operation !== 'string' || !operation.startsWith('auth.')) return;
  if (typeof status !== 'number') return;
  const bucket = minuteBucket(clock);
  swallow(
    redis.incrementWithExpiry(
      `alert-http-total-${bucket}`,
      HTTP_BUCKET_TTL_SECONDS,
    ),
  );
  if (status >= 500)
    swallow(
      redis.incrementWithExpiry(
        `alert-http-5xx-${bucket}`,
        HTTP_BUCKET_TTL_SECONDS,
      ),
    );
};

/**
 * LAUNCH-15.3: the oldest overdue closure cleanup, by account and step, as
 * `billing.cleanup.overdue` names it (`operation` is `billing.cleanup.<step>`).
 * Fields that do not make a mark are dropped, never half-written.
 */
const recordCleanupOverdue = (
  redis: AlertRecorderRedis,
  fields: Readonly<Record<string, unknown>>,
): void => {
  const { operation, userId, oldestAgeMs, pending } = fields;
  const prefix = 'billing.cleanup.';
  const mark = overdueCleanupMarkSchema.safeParse({
    userId,
    step:
      typeof operation === 'string' && operation.startsWith(prefix)
        ? operation.slice(prefix.length)
        : undefined,
    oldestAgeMs,
    pending,
  });
  if (!mark.success) return;
  swallow(
    redis.setEphemeral(
      BILLING_CLEANUP_OVERDUE_KEY,
      JSON.stringify(mark.data),
      OVERDUE_MARK_TTL_SECONDS,
    ),
  );
};

/** An outage's first and latest occurrence, both UTC ISO timestamps. */
type OutageMark = { readonly sinceIso: string; readonly lastIso: string };

const withinBridge = (mark: OutageMark, nowIso: string): boolean =>
  instantMs(nowIso) - instantMs(mark.lastIso) <=
  UNAVAILABLE_MARK_TTL_SECONDS * 1000;

/**
 * The in-process twin of `markOccurrenceSince`: keeps the since-time while
 * occurrences arrive within the bridging TTL, and starts a new outage after
 * a longer quiet gap.
 */
const nextOutageMark = (mark: OutageMark | null, nowIso: string): OutageMark =>
  mark !== null && withinBridge(mark, nowIso)
    ? { sinceIso: mark.sinceIso, lastIso: nowIso }
    : { sinceIso: nowIso, lastIso: nowIso };

/**
 * Derives AUTH-7.7's durable, bounded-cardinality Redis alert state from the
 * structured event stream — no call site of its own. `withAlertRecording`
 * below feeds it every event the composed `Logger` emits.
 */
export function createAlertRecorder({
  redis,
  clock,
}: {
  readonly redis: AlertRecorderRedis;
  readonly clock: Clock;
}) {
  // ISSUE-191: the limiter's Redis is the one the marker below is written
  // to, so its outage loses that marker; this process's own copy survives it.
  let limiterOutage: OutageMark | null = null;
  return {
    /**
     * When this process first saw the rate limiter unavailable in the current
     * outage, or null once none has occurred within the bridging TTL.
     */
    limiterUnavailableSince(): string | null {
      return limiterOutage !== null && withinBridge(limiterOutage, clock.now())
        ? limiterOutage.sinceIso
        : null;
    },
    observe(event: string, fields: Readonly<Record<string, unknown>>): void {
      switch (event) {
        case 'auth.session.unavailable':
          swallow(
            redis.markOccurrenceSince(
              'alert-unavailable-storage',
              clock.now(),
              UNAVAILABLE_MARK_TTL_SECONDS,
            ),
          );
          return;
        case 'auth.rate_limit.unavailable':
          limiterOutage = nextOutageMark(limiterOutage, clock.now());
          swallow(
            redis.markOccurrenceSince(
              'alert-unavailable-limiter',
              clock.now(),
              UNAVAILABLE_MARK_TTL_SECONDS,
            ),
          );
          return;
        case 'mail.failed':
          swallow(
            redis.incrementWithExpiry(
              'alert-mail-consecutive-failures',
              DELIVERY_FAILURE_WINDOW_SECONDS,
            ),
          );
          return;
        case 'mail.shed':
          // ISSUE-220: a count per minute, no address or task identity.
          swallow(
            redis.incrementWithExpiry(
              `alert-mail-shed-${minuteBucket(clock)}`,
              HTTP_BUCKET_TTL_SECONDS,
            ),
          );
          return;
        case 'auth.rate_limit.network_denied':
          // AUTH-3.10: a count per minute, no scope, network or client.
          swallow(
            redis.incrementWithExpiry(
              `alert-network-denied-${minuteBucket(clock)}`,
              HTTP_BUCKET_TTL_SECONDS,
            ),
          );
          return;
        case 'mail.sent':
          swallow(redis.delete('alert-mail-consecutive-failures'));
          return;
        // ISSUE-1007: the run, never a target: one target's success says
        // nothing about the others.
        case 'retention.run.completed':
          swallow(
            redis.setEphemeral(
              'alert-retention-last-success',
              clock.now(),
              SUCCESS_MARKER_TTL_SECONDS,
            ),
          );
          return;
        case 'worker.run.completed':
          if (isScheduledWorker(fields.operation))
            swallow(
              redis.setEphemeral(
                workerSuccessKey(fields.operation),
                clock.now(),
                SUCCESS_MARKER_TTL_SECONDS,
              ),
            );
          return;
        case 'billing.cleanup.overdue':
          recordCleanupOverdue(redis, fields);
          return;
        case 'http.request.completed':
        case 'http.request.failed':
          recordHttpOutcome(redis, clock, fields);
          return;
        default:
          return;
      }
    },
  };
}

export type AlertRecorder = ReturnType<typeof createAlertRecorder>;

/**
 * Wraps a `Logger` so every event it logs — and every event any of its
 * children log — reaches each recorder's `observe` once, first. Recorders
 * see the fields every ancestor `child` bound merged under the call's own
 * (ISSUE-173): `handleOperation` binds `operation` on its request child and
 * logs only `status` and `durationMs`, so observing the call fields alone
 * dropped every HTTP outcome. The composition root (`app.ts`) applies this
 * once with all its recorders; every existing `logger.log` call site across
 * the app (auth, retention, HTTP) feeds AUTH-7.7's alert state and metrics
 * with no per-site change.
 */
export function withAlertRecording(
  logger: Logger,
  ...recorders: ReadonlyArray<Pick<AlertRecorder, 'observe'>>
): Logger {
  const wrap = (target: Logger, bound: LogFields): Logger => ({
    log: (event, fields, message) => {
      const observed = { ...bound, ...fields };
      for (const recorder of recorders) recorder.observe(event, observed);
      target.log(event, fields, message);
    },
    child: (fields) => wrap(target.child(fields), { ...bound, ...fields }),
  });
  return wrap(logger, {});
}
