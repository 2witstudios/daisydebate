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
 * stopped renewing. The media worker reads it and never writes it.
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
        insert into media_floor_governance (singleton, governed_until)
        values (true, clock_timestamp() + ${lapseMs} * interval '1 millisecond')
        on conflict (singleton) do update set governed_until =
          greatest(media_floor_governance.governed_until, excluded.governed_until)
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
