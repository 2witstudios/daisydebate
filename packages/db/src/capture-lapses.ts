import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { postgresInstantMs, query, run } from './raw-rows';
import type { Tx } from './tx';

/**
 * Records the capture lapse a lease claim ends (LAUNCH-8.9a, ADR 0973): from
 * the last instant the previous worker is known to have held the session (its
 * last claim, renewal or graceful release while its lease was live, not its
 * lease's run-out 10 to 15 s later), or from
 * the session's start when no worker ever held it, to `now`, the claim. A live
 * lease ends no lapse, so callers pass only an expired or missing one.
 */
export async function recordCaptureLapse(
  tx: Tx,
  input: {
    readonly sessionId: string;
    /** The replaced lease's last claim, renewal or live release; null when none was ever held. */
    readonly lastHeldAt: Date | null;
    readonly now: Date;
  },
) {
  await run(
    tx,
    sql`
    insert into media_capture_lapses (session_id, lapsed_from, lapsed_to)
    select s.id, coalesce(${input.lastHeldAt}::timestamptz, s.created_at), ${input.now}::timestamptz
    from media_sessions s
    where s.id=${input.sessionId}
      and coalesce(${input.lastHeldAt}::timestamptz, s.created_at) < ${input.now}::timestamptz
    on conflict do nothing`,
  );
}

/**
 * Every span in which no capture worker held any of a Round's media sessions,
 * as epoch-millisecond ranges, read at freeze: each recorded lapse, a lease
 * that has run out and not been claimed since (open from its last renewal
 * until this read), and a
 * session no worker ever held (open from its start). The database's clock
 * decides, so no caller compares an instant with its own clock.
 */
export async function readCaptureLapses(tx: Tx, roundId: string) {
  return query(
    tx,
    z.object({ start: postgresInstantMs, end: postgresInstantMs }),
    sql`
    select x.lapsed_from as start, x.lapsed_to as "end"
    from media_capture_lapses x
    join media_sessions s on s.id=x.session_id
    where s.round_id=${roundId}
    union all
    select l.renewed_at, clock_timestamp()
    from media_worker_leases l
    join media_sessions s on s.id=l.session_id
    where s.round_id=${roundId} and l.expires_at < clock_timestamp()
    union all
    select s.created_at, clock_timestamp()
    from media_sessions s
    where s.round_id=${roundId}
      and not exists (select 1 from media_worker_leases l where l.session_id=s.id)
    order by 1`,
  );
}
