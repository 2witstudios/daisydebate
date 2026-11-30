import { instantMs } from '@daisy/clock';
import {
  floorBoundaries,
  floorClockOf,
} from '@daisy/debate-engine/floor-instants';
import { z } from 'zod';
import { activeRoomSchema } from '@daisy/protocol/active-room';
import { leadSeatOf } from '@daisy/protocol/format-seating';
import type { RoundView } from '@daisy/protocol/round-view';
import { sameSeat, type SeatRef } from '@daisy/protocol/seats';

type Seated = {
  readonly rules: {
    readonly segments: readonly {
      readonly speak: RoundView['rules']['segments'][number]['speak'];
    }[];
  };
  readonly participants: readonly (
    | { readonly id: string; readonly actorId: string; readonly seat: SeatRef }
    | { readonly seat: unknown }
  )[];
};

/**
 * Which member speaks the segment at `sequence`, and the participant id their
 * own command names. A member is found by actor, never by the placement they
 * claimed: Start round's coin may swap which side a team argues (ADR 0145), so
 * a member who claimed the Affirmative placement can hold the Negative seat.
 */
export const speakerOf = <Member extends { readonly actorId: string }>(
  round: Seated,
  sequence: number,
  members: readonly Member[],
) => {
  const rule = round.rules.segments[sequence];
  const lead = rule ? leadSeatOf(rule.speak) : null;
  if (!lead) return null;
  for (const member of members) {
    const own = ownSeatOf(round, member.actorId);
    if (own && sameSeat(own.seat, lead))
      return { member, participantId: own.id };
  }
  return null;
};

/** A member's own seat in the Round, by actor; null when they hold none. */
export const ownSeatOf = (round: Seated, actorId: string) => {
  for (const entry of round.participants)
    if ('actorId' in entry && entry.actorId === actorId) return entry;
  return null;
};

/**
 * When the next speaker's microphone is due once a speech has ended: the
 * engine's own first floor boundary from that end. It opens one microphone
 * lead before the next clock, so a countdown shorter than the lead opens it on
 * the yield's commit.
 */
export const nextGrantDueAtMs = (after: Parameters<typeof floorClockOf>[0]) => {
  const endedAt = after.segments.at(-1)?.endedAt;
  if (!endedAt) return null;
  const endedAtMs = instantMs(endedAt);
  const ahead = floorBoundaries(floorClockOf(after)).filter(
    (at) => at >= endedAtMs,
  );
  return ahead.length ? Math.min(...ahead) : endedAtMs;
};

const refusalSchema = z.object({
  refusal: z.literal('active-room'),
  activeRoom: activeRoomSchema,
});
const roundOfHref = /^\/rounds\/([a-z0-9]{24})\/room$/;

/**
 * What holds a member when a claim is refused `active-room` by one of the
 * pair's own earlier attempts: a Room a failed start left assembling or ready,
 * whose seat the member leaves, or a live Round a failed settle left, which
 * the member forfeits, as a host in either place would before starting again.
 */
export const heldBy = (
  body: unknown,
):
  | { readonly kind: 'room'; readonly roomId: string }
  | { readonly kind: 'round'; readonly roundId: string }
  | null => {
  const parsed = refusalSchema.safeParse(body);
  if (!parsed.success) return null;
  const room = parsed.data.activeRoom;
  if (room.phase !== 'live') return { kind: 'room', roomId: room.id };
  const roundId = roundOfHref.exec(room.href)?.[1];
  return roundId ? { kind: 'round', roundId } : null;
};

/**
 * What a fresh read says about a yield whose answer was refused 5xx, after the
 * session already replayed its command id: still open, so press again; ended
 * and still the latest, so the press committed and its boundary is measured
 * from this read; or ended with the next speech already open, so the boundary
 * passed unwatched and is let pass rather than read as a late grant.
 */
export const yieldOutcome = (
  round: {
    readonly segments: readonly {
      readonly sequence: number;
      readonly endedAt: string | null;
    }[];
  },
  sequence: number,
): 'press-again' | 'landed' | 'passed' => {
  const yielded = round.segments.find(
    (segment) => segment.sequence === sequence,
  );
  if (!yielded?.endedAt) return 'press-again';
  return round.segments.at(-1)?.sequence === sequence ? 'landed' : 'passed';
};
