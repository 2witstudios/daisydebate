import type { Waits } from '@daisy/clock';
import type { Logger } from '@daisy/logger';
import type { ErrorReporter } from '@daisy/observability';
import { withTimeout } from '@daisy/observability';
import { handleOperation } from '../../server/http';

type Probe = { readonly health: () => Promise<boolean> };

/**
 * `/api/health/ready`: ready only once start-up checks have settled, while not
 * draining, and while PostgreSQL answers within two seconds. Redis is asked
 * too, so its failure is reported (`redis.command.failed`), but never decides:
 * Fly's proxy routes only to a ready machine, and a live Round, its members
 * and capture's ingress all need web while Redis, expendable, is gone
 * (LAUNCH-8.8c, ADR 0973).
 */
export function createReadinessHandler({
  database,
  redis,
  isDraining,
  startupChecked = () => true,
  logger,
  reporter,
  waits,
}: {
  readonly database: Probe;
  /** Asked for its report only: its answer never makes web unready. */
  readonly redis: Probe;
  readonly isDraining: () => boolean;
  /** False until start-up checks that must precede traffic have settled. */
  readonly startupChecked?: () => boolean;
  readonly logger: Logger;
  /** ADR 0037: where a 5xx from this handler's raw error goes, scrubbed. */
  readonly reporter: ErrorReporter;
  /** The time each store's two-second answer is measured on (R4.7). */
  readonly waits: Waits;
}) {
  return (request: Request) =>
    handleOperation(
      logger,
      request,
      'health.readiness',
      async () => {
        const [databaseAnswer] = await Promise.allSettled([
          withTimeout(waits, database.health(), 2000),
          withTimeout(waits, redis.health(), 2000),
        ]);
        const ready =
          !isDraining() &&
          startupChecked() &&
          databaseAnswer.status === 'fulfilled' &&
          databaseAnswer.value;
        return Response.json(
          { status: ready ? 'ready' : 'unavailable' },
          { status: ready ? 200 : 503 },
        );
      },
      reporter,
    );
}
