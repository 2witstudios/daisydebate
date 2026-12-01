import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { query } from './raw-rows';
import type { Tx } from './tx';

/**
 * The end of the current speakers' last confirmed audio: what capture heard of a person,
 * and a bot's authored lines (ADR 0122): the end of a phrase it played whole, or the
 * start of one cut short, which it says again whole on resume. Never before the open
 * speaking interval, whose close this becomes. Null when nobody holds an interval.
 * With `before`, only audio confirmed by then counts: a hold from a lapse web came back
 * from must not take audio capture confirmed after it (LAUNCH-8.1).
 */
export async function confirmedUntil(
  tx: Tx,
  roundId: string,
  before?: string,
): Promise<string | null> {
  const heardBy = (instant: SQL) =>
    before === undefined
      ? sql``
      : sql` and ${instant} <= ${before}::timestamptz`;
  const botEnd = sql`case when u.complete and not u.interrupted
          then u.created_at + u.bot_duration_ms * interval '1 millisecond'
          else u.created_at end`;
  const rows = await query(
    tx,
    z.object({ confirmed_until: z.union([z.string(), z.date()]).nullable() }),
    sql`
    with holders as (
      select segment_id, round_participant_id, started_at
      from round_speaking_intervals
      where round_id = ${roundId} and ended_at is null
    )
    select greatest(
      (select max(started_at) from holders),
      (select max(o.observed_until) from transcript_observations o
        join holders h using (segment_id, round_participant_id)
        where o.round_id = ${roundId}${heardBy(sql`o.observed_until`)}),
      (select max(${botEnd})
        from utterances u
        join holders h using (segment_id, round_participant_id)
        where u.round_id = ${roundId} and u.bot_phrase_id is not null${heardBy(botEnd)})
    ) as confirmed_until
  `,
  );
  const value = rows[0]?.confirmed_until ?? null;
  return value === null ? null : new Date(value).toISOString();
}
