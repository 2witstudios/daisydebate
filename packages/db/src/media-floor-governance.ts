import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createAppError } from '@daisy/errors';
import { postgresInstantMs, query } from './raw-rows';
import type { TxSource } from './tx';

/** The longest lapse a renewal accepts; the stated one is far shorter. */
const MAX_LAPSE_MS = 60_000;

/**
 * Web's floor governance (LAUNCH-7.1, ADR 0943): one statement pushes the one
 * instant to `lapseMs` past the database clock. Any live web process renews it
 * and none moves it back, so it lapses only once every web process has
 * stopped renewing. A renewal that finds it run out records the lapse it ends
 * in `media_floor_lapses` (LAUNCH-8.1), and drops those older than a day,
 * longer than any Round runs. The row as migrated, at the epoch, was never
 * governance, so it records nothing. The media worker reads it and never writes it.
 */
export const floorGovernanceOperations = ({
  database,
}: {
  readonly database: TxSource;
}) => ({
  async renewFloorGovernance(lapseMs: number) {
    if (!Number.isSafeInteger(lapseMs) || lapseMs < 1 || lapseMs > MAX_LAPSE_MS)
      throw createAppError('VALIDATION');
    const [row] = await query(
      database,
      z.object({ governed_until: postgresInstantMs }),
      sql`
        with clock as (select clock_timestamp() as now),
        -- The statement's snapshot: the instant before this renewal, whichever
        -- sub-statement runs first. Two renewals that both find it run out
        -- record one lapse, by its key.
        prior as (
          select governed_until from media_floor_governance where singleton),
        lapse as (
          insert into media_floor_lapses (lapsed_from, lapsed_to)
          select prior.governed_until, clock.now from prior, clock
          where prior.governed_until < clock.now
            and prior.governed_until > to_timestamp(0)
          on conflict do nothing),
        pruned as (
          delete from media_floor_lapses using prior, clock
          where prior.governed_until < clock.now
            and media_floor_lapses.lapsed_to < clock.now - interval '1 day')
        insert into media_floor_governance (singleton, governed_until)
        select true, now + ${lapseMs} * interval '1 millisecond' from clock
        on conflict (singleton) do update set governed_until = greatest(
          media_floor_governance.governed_until, excluded.governed_until)
        returning governed_until`,
    );
    if (!row) throw createAppError('INVARIANT');
    return { governedUntilMs: row.governed_until };
  },
  /**
   * The room a floor guard may administer for one session (LAUNCH-7.2): its
   * current vendor room, read-only, and whether the session has ended.
   */
  async readGuardedRoom(input: {
    readonly roundId: string;
    readonly sessionId: string;
  }) {
    const [row] = await query(
      database,
      z.object({ room_name: z.string(), ended: z.boolean() }),
      sql`
        select room_name, ended_at is not null as ended
        from media_sessions
        where id = ${input.sessionId} and round_id = ${input.roundId}`,
    );
    return row ? { roomName: row.room_name, ended: row.ended } : null;
  },
});
