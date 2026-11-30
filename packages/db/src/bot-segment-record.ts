import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createAppError } from '@daisy/errors';
import type { BotPublicationScope } from './bot-publication-context';
import { postgresInstantMs, query } from './raw-rows';
import type { Tx } from './tx';

/**
 * What the stored Round holds for a bot seat's segment when its claim
 * starts, so a restarted seat resumes rather than starting over (INTX-20,
 * BOTI-5). Facts only: what the seat does with them is the bot's own rule.
 */
export type BotSegmentRecord = {
  /** The segment's position in the Round, which a floor command names. */
  readonly sequence: number;
  /**
   * The Round's frozen bot-interjections fact (`rounds.bot_interjections`),
   * recorded at the start-round freeze and never the release flag itself.
   */
  readonly interjections: boolean;
  /** The segment's lines in transcript order: whose, and when each ended (database ms). */
  readonly lines: readonly {
    readonly participantId: string;
    readonly endedAtMs: number;
  }[];
};

/**
 * Reads the claim's segment record inside the claim's own transaction. An
 * authored line ends when its audio does (its start plus its length); a
 * captured clip at the segment's start plus its offset and length; a line
 * with neither is dated at its row.
 */
export async function readBotSegmentRecord(
  tx: Tx,
  scope: Pick<BotPublicationScope, 'roundId' | 'segmentId'>,
): Promise<BotSegmentRecord> {
  const [segment] = await query(
    tx,
    z.object({ sequence: z.int().min(0), bot_interjections: z.boolean() }),
    sql`select s.sequence, r.bot_interjections
      from round_segments s join rounds r on r.id=s.round_id
      where s.id=${scope.segmentId} and s.round_id=${scope.roundId}`,
  );
  if (!segment) throw createAppError('CONFLICT', 'The segment is not live');
  const lines = await query(
    tx,
    z.object({
      round_participant_id: z.string(),
      ended_at: postgresInstantMs,
    }),
    sql`select u.round_participant_id, case
        when u.bot_phrase_id is not null
          then u.created_at + u.bot_duration_ms * interval '1 millisecond'
        when u.capture_track_id is not null
          then s.started_at + (u.capture_start_offset_ms + u.capture_duration_ms) * interval '1 millisecond'
        else u.created_at end as ended_at
      from utterances u
      join round_segments s on s.id=u.segment_id and s.round_id=u.round_id
      where u.round_id=${scope.roundId} and u.segment_id=${scope.segmentId}
      order by u.sequence`,
  );
  return {
    sequence: segment.sequence,
    interjections: segment.bot_interjections,
    lines: lines.map((line) => ({
      participantId: line.round_participant_id,
      endedAtMs: line.ended_at,
    })),
  };
}
