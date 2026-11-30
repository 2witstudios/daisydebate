import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createAppError } from '@daisy/errors';
import {
  askableAgainst,
  policyIn,
} from '@daisy/protocol/interjection-coverage';
import { leadSeatOf } from '@daisy/protocol/format-seating';
import {
  benchOfSide,
  isDebatingSeat,
  sameSeat,
  sideOfSeat,
  type SeatRef,
} from '@daisy/protocol/seats';
import type { BotPublicationScope } from './bot-publication-context';
import type { RoundHydration } from './round-hydration';
import { postgresInstantMs, query } from './raw-rows';
import type { Tx } from './tx';

/**
 * What the stored Round holds for a bot seat's segment when its claim
 * starts, so a restarted seat resumes rather than starting over (INTX-20,
 * BOTI-5), and what its part in the segment's points is (BOTI-1). Facts
 * only: what the seat does with them is the bot's own rule.
 */
export type BotSegmentRecord = {
  /** The segment's position in the Round, which a floor command names. */
  readonly sequence: number;
  /**
   * The Round's frozen bot-interjections fact (`rounds.bot_interjections`),
   * recorded at the start-round freeze; never the release flag itself.
   */
  readonly interjections: boolean;
  /** The segment's lines in transcript order: whose, and when each ended (database ms). */
  readonly lines: readonly {
    readonly participantId: string;
    readonly endedAtMs: number;
  }[];
  /**
   * The seat's part in the segment's points of information, when the Round's
   * fact is on and the segment takes points: the speech's owner answers
   * them, a seat the policy lets ask offers them. Null for every other seat.
   */
  readonly point: {
    readonly role: 'owner' | 'opponent';
    /** The speech's owner: the seat that answers points. */
    readonly owner: string;
    readonly policy: {
      readonly maxDurationMs: number;
      readonly protectedStartMs: number;
      readonly protectedEndMs: number;
      readonly requestLapseMs: number;
    };
    /** The seats whose accepted point spends this seat's: its side, or its bench. */
    readonly allies: readonly string[];
    /** Every seat in seat order. */
    readonly seatOrder: readonly string[];
    /** The speech's scheduled length. */
    readonly speechMs: number;
  } | null;
};

type Seat = RoundHydration['participants'][number];

/** The seat's part in a segment's points, from the frozen rules (null for none). */
function pointPartOf(
  round: RoundHydration,
  seat: Seat,
  sequence: number,
): BotSegmentRecord['point'] {
  const policy = round.botInterjections
    ? policyIn(round.rules, sequence, 'poi')
    : null;
  const rule = round.rules.segments[sequence];
  const lead = rule === undefined ? null : leadSeatOf(rule.speak);
  if (policy === null || policy.requestLapseMs === null || lead === null)
    return null;
  const groupOf = (of: SeatRef): string | null => {
    const side = sideOfSeat(of);
    if (side === null) return null;
    return policy.from === 'other-bench'
      ? benchOfSide(round.rules.sides, side)
      : side;
  };
  const debaters = round.participants.filter((one) => isDebatingSeat(one.seat));
  const owner = debaters.find((one) => sameSeat(one.seat, lead));
  const group = groupOf(seat.seat);
  // Legality's own rule decides who may offer against the owner (INTJ-6):
  // the record never restates it.
  const role = sameSeat(seat.seat, lead)
    ? 'owner'
    : owner !== undefined &&
        (policy.from === 'other-side' || policy.from === 'other-bench') &&
        askableAgainst(round.rules, policy, seat.seat, owner.seat)
      ? 'opponent'
      : null;
  if (role === null || owner === undefined || !isDebatingSeat(seat.seat))
    return null;
  return {
    role,
    owner: owner.id,
    policy: {
      maxDurationMs: policy.maxDurationMs,
      protectedStartMs: policy.protectedStartMs,
      protectedEndMs: policy.protectedEndMs,
      requestLapseMs: policy.requestLapseMs,
    },
    allies: debaters
      .filter((one) => one.id !== seat.id && groupOf(one.seat) === group)
      .map((one) => one.id),
    seatOrder: round.participants.map((one) => one.id),
    speechMs: rule?.durationMs ?? 0,
  };
}

/**
 * Reads the claim's segment record inside the claim's own transaction. An
 * authored line ends when its audio does (its start plus its length); a
 * captured clip at the segment's start plus its offset and length; a line
 * with neither is dated at its row.
 */
export async function readBotSegmentRecord(
  tx: Tx,
  round: RoundHydration,
  seat: Seat,
  scope: Pick<BotPublicationScope, 'roundId' | 'segmentId'>,
): Promise<BotSegmentRecord> {
  const segment = round.segments.find((one) => one.id === scope.segmentId);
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
    interjections: round.botInterjections,
    lines: lines.map((line) => ({
      participantId: line.round_participant_id,
      endedAtMs: line.ended_at,
    })),
    point: pointPartOf(round, seat, segment.sequence),
  };
}
