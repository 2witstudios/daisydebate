import { instantMs } from '@daisy/clock';
import { isRoundOver } from '@daisy/protocol/round';
import type { RoundView } from '@daisy/protocol/round-view';
import type { roundTranscriptReadSchema } from '@daisy/protocol/round-transcript';
import type { z } from 'zod';
import { seatKey, seatLabel, type SeatRef } from '@daisy/protocol/seats';
import type { RoundFacts, RoundTranscript } from './round-reader';

type Seated = { readonly seat: SeatRef };
type RoundTranscriptRead = z.infer<typeof roundTranscriptReadSchema>;

/**
 * A seat as the Assistant names it: its side or kind, numbered only when
 * the Round has several of the kind. Never a participant's name: the model
 * provider is given sides and seats, not people.
 */
const labelOf = (
  round: {
    readonly rules: Pick<RoundView['rules'], 'sides'>;
    readonly participants: readonly Seated[];
  },
  seat: SeatRef,
) =>
  seatLabel(
    round.rules.sides,
    seat,
    round.participants.filter(
      (other) =>
        other.seat.kind === seat.kind &&
        (seat.kind !== 'side' ||
          (other.seat.kind === 'side' && other.seat.side === seat.side)),
    ).length,
  );

const scheduled = (speak: RoundView['rules']['segments'][number]['speak']) =>
  speak.rights === 'one' ? speak.seat : speak.lead;

/** A Round's facts for the member in `actorId`'s seat, at `nowMs`. */
export function roundFactsOf(
  view: RoundView,
  actorId: string,
  nowMs: number,
): RoundFacts {
  const mine = view.participants.find(
    (one) => 'actorId' in one && one.actorId === actorId,
  );
  const played = new Map(
    view.segments.map((row) => [row.rulesSegmentKey, row]),
  );
  const prep = view.rules.inRoundPrep;
  const running = view.checkpoint?.prep;
  return {
    resolution: view.topic,
    seat: mine ? labelOf(view, mine.seat) : null,
    speeches: view.rules.segments.map((segment) => {
      const row = played.get(segment.key);
      const speaker = scheduled(segment.speak);
      return {
        key: segment.key,
        label: segment.label,
        speaker: speaker ? labelOf(view, speaker) : null,
        minutes: Math.round(((row?.durationMs ?? 0) / 60_000) * 10) / 10,
        state:
          row === undefined
            ? 'upcoming'
            : row.endedAt === null && !isRoundOver(view.status)
              ? 'live'
              : 'done',
      };
    }),
    prepLeft:
      prep && view.checkpoint
        ? view.rules.sides.map((side) => {
            const spent =
              (view.checkpoint?.prep_consumed_ms[side.key] ?? 0) +
              (running?.phase === 'running' && running.side === side.key
                ? Math.max(0, nowMs - instantMs(running.started_at))
                : 0);
            return {
              side: side.label,
              seconds: Math.max(
                0,
                Math.round((prep.budgetMsPerSide - spent) / 1_000),
              ),
            };
          })
        : [],
  };
}

/** A Round's transcript as lines by speech and seat, with unfinished speeches named. */
export function roundTranscriptOf(read: RoundTranscriptRead): RoundTranscript {
  const { round } = read;
  const keyOf = new Map(
    round.segments.map((row) => [row.id, row.rulesSegmentKey]),
  );
  const seatOf = new Map(
    round.participants.flatMap((one) =>
      'id' in one ? [[one.id, one.seat] as const] : [],
    ),
  );
  const seated = [
    ...new Map(
      [...seatOf.values()].map((seat) => [seatKey(seat), { seat }]),
    ).values(),
  ];
  return {
    lines: read.utterances.map((line) => {
      const seat = seatOf.get(line.roundParticipantId);
      return {
        speech: keyOf.get(line.segmentId) ?? String(line.segmentSequence),
        speaker: seat
          ? labelOf({ rules: round.rules, participants: seated }, seat)
          : 'A speaker',
        text: line.text.replace(/\s+/g, ' ').trim(),
        complete: line.complete,
      };
    }),
    partial: [
      ...new Set(
        read.streams
          .filter((stream) => stream.state !== 'complete')
          .map((stream) => keyOf.get(stream.segmentId) ?? '?'),
      ),
    ],
  };
}
