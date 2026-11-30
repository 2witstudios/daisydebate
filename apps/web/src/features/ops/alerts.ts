import type { Clock, Waits } from '@daisy/clock';
import type { Logger } from '@daisy/logger';
import type { ErrorReporter } from '@daisy/observability';
import {
  evaluateAlerts,
  readAlertSnapshot,
  type AlertStateRedis,
  type LocalAlertState,
  type RunningWorker,
} from './alert-state';
import { handleOperation } from '../../server/http';
import { requireProbeToken } from './probe-auth';

/**
 * `GET /api/ops/alerts` (AUTH-7.7): a non-mutating, token-gated read of the
 * current alert-condition snapshot. The scheduled probe workflow (outside
 * this app, which cannot alert on its own outage) calls this and fires an operator
 * alert for whatever `conditions` names — on GitHub's own best-effort
 * schedule, which is described in ADR 0046: GitHub's
 * `schedule` trigger measures 2-5 hours apart in production, not the 5
 * minutes `auth-alerts.yml` configures, and no new scheduler is planned for
 * staging. Every field is a count, a timestamp or a condition's name, except
 * that an overdue Stripe cleanup names its Daisy account id and step
 * (LAUNCH-15.3) — never an email, token, client address or Stripe identifier.
 * The probe posts summaries only to Incidents, never to its public job log.
 */
export function createAlertsHandler({
  logger,
  reporter,
  redis,
  local,
  clock,
  waits,
  workers,
  token,
}: {
  readonly logger: Logger;
  /** ADR 0037: where a 5xx from this handler's raw error goes, scrubbed. */
  readonly reporter: ErrorReporter;
  readonly redis: AlertStateRedis;
  /** What this process saw itself, readable when Redis is not (ISSUE-191). */
  readonly local: LocalAlertState;
  readonly clock: Clock;
  /** Bounds the Redis read (R4.7). */
  readonly waits: Waits;
  readonly workers: readonly RunningWorker[];
  /** Read lazily per request: baseline startup never requires auth configuration (ADR 0020). */
  readonly token: () => string;
}) {
  return (request: Request) =>
    handleOperation(
      logger,
      request,
      'ops.alerts',
      async () => {
        requireProbeToken(request, token());
        const snapshot = await readAlertSnapshot({
          redis,
          local,
          clock,
          waits,
          workers,
        });
        return Response.json({
          now: snapshot.nowIso,
          conditions: evaluateAlerts(snapshot),
          snapshot,
        });
      },
      reporter,
    );
}
