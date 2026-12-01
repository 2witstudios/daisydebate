import { instantMs } from '@daisy/clock/instant';
import { mediaWindowEndsAt } from './media-window';
import { dueAfterStops, type ClockStop } from '@daisy/protocol/clock-stops';
import {
  roundStartPolicy,
  startGateInstant,
} from '@daisy/protocol/round-start-policy';
import { segmentDueAtMs } from '@daisy/protocol/segment-end';
import type { RuntimeCheckpoint } from '@daisy/protocol/round';
import {
  interjectionEndsAtMs,
  type InterjectionPolicy,
} from '@daisy/protocol/interjection';

/** What a Round's clock boundaries are read from, in the browser's view or a server row. */
export type FloorClock = {
  readonly startedAt: string | null;
  readonly countdownMs: number;
  readonly segmentTotal: number;
  readonly prepBudgetMs: number | null;
  readonly activePrep: {
    readonly startedAt: string;
    readonly consumedMs: number;
  } | null;
  /** Spans the clock did not run, closed: every wait is due that much later. */
  readonly stops: readonly ClockStop[];
  /** When prep ended: the next clock is one microphone lead after it. */
  readonly prepEndedAt: string | null;
  /**
   * The speaking interjection (INTJ-3): when it took the floor, and when it
   * gives the floor back by itself. Null when none speaks. A stopped clock's
   * speech end is reserved past it, so the segment's own due never comes
   * first (ADR 0939).
   */
  readonly interjection: {
    readonly grantedAt: string;
    readonly endsAtMs: number;
  } | null;
  /** A start gate's own instant for the coming segment; null when none holds it. */
  readonly startGateAt: string | null;
  /** A platform incident holds the clock: only its countdown's end moves anything. */
  readonly hold: { readonly resumesAt: string | null } | null;
  readonly segmentCount: number;
  readonly lastSegment: {
    readonly startedAt: string;
    readonly endedAt: string | null;
    readonly durationMs: number;
    readonly returnedMs: number;
  } | null;
};
/** When the open segment is due, from its committed row. */
export const dueAt = (segment: NonNullable<FloorClock['lastSegment']>) =>
  segmentDueAtMs({
    startedAtMs: instantMs(segment.startedAt),
    durationMs: segment.durationMs,
    returnedMs: segment.returnedMs,
  });

/** A Round as the browser's view and a server snapshot both carry it. */
type ClockedRound = {
  readonly startedAt: string | null;
  readonly rules: {
    readonly countdownMs: number;
    readonly segments: readonly unknown[];
    readonly inRoundPrep?: { readonly budgetMsPerSide: number } | null;
    readonly interaction?: {
      readonly interjections: readonly InterjectionPolicy[];
    };
  };
  readonly checkpoint: Pick<
    RuntimeCheckpoint,
    | 'prep'
    | 'prep_consumed_ms'
    | 'clock_stops'
    | 'incident'
    | 'start_gate'
    | 'interjection'
  > | null;
  readonly segments: readonly NonNullable<FloorClock['lastSegment']>[];
};
/**
 * What a floor clock is built from: a Round's rule facts, its checkpoint and its
 * segments' count and last row. The browser's view and the tick's row both
 * reach the checkpoint only through here.
 */
export type FloorClockFacts = {
  readonly startedAt: string | null;
  readonly countdownMs: number;
  readonly segmentTotal: number;
  readonly prepBudgetMs: number | null;
  /** The interjection policies the rules froze; each kind's maximum ends its holder's floor. */
  readonly interjections: readonly InterjectionPolicy[];
  readonly checkpoint: ClockedRound['checkpoint'];
  readonly segmentCount: number;
  readonly lastSegment: FloorClock['lastSegment'];
};
const interjectionOf = (
  checkpoint: FloorClockFacts['checkpoint'],
  interjections: readonly InterjectionPolicy[],
): FloorClock['interjection'] => {
  const interjection = checkpoint?.interjection;
  if (interjection?.phase !== 'speaking') return null;
  const endsAtMs = interjectionEndsAtMs(interjection, interjections);
  return endsAtMs === null
    ? null
    : { grantedAt: interjection.granted_at, endsAtMs };
};
export const floorClockFrom = (facts: FloorClockFacts): FloorClock => {
  const { checkpoint } = facts;
  const prep = checkpoint?.prep;
  const incident = checkpoint?.incident ?? { phase: 'none' as const };
  return {
    startedAt: facts.startedAt,
    countdownMs: facts.countdownMs,
    segmentTotal: facts.segmentTotal,
    prepBudgetMs: facts.prepBudgetMs,
    activePrep:
      prep?.phase === 'running'
        ? {
            startedAt: prep.started_at,
            consumedMs: checkpoint?.prep_consumed_ms[prep.side] ?? 0,
          }
        : null,
    stops: checkpoint?.clock_stops ?? [],
    prepEndedAt: prep?.phase === 'lead' ? prep.ended_at : null,
    interjection: interjectionOf(checkpoint, facts.interjections),
    startGateAt: checkpoint?.start_gate
      ? startGateInstant(checkpoint.start_gate)
      : null,
    hold:
      incident.phase === 'none'
        ? null
        : { resumesAt: incident.phase === 'resuming' ? incident.until : null },
    segmentCount: facts.segmentCount,
    lastSegment: facts.lastSegment,
  };
};
export const floorClockOf = (round: ClockedRound): FloorClock =>
  floorClockFrom({
    startedAt: round.startedAt,
    countdownMs: round.rules.countdownMs,
    segmentTotal: round.rules.segments.length,
    prepBudgetMs: round.rules.inRoundPrep?.budgetMsPerSide ?? null,
    interjections: round.rules.interaction?.interjections ?? [],
    checkpoint: round.checkpoint,
    segmentCount: round.segments.length,
    lastSegment: round.segments.at(-1) ?? null,
  });
/** The stops are all closed here: an open one has no boundary until it ends. */
const dueThroughStops = (clock: FloorClock, anchorMs: number, waitMs: number) =>
  dueAfterStops(anchorMs, waitMs, clock.stops, anchorMs);
const gapBoundaries = (clock: FloorClock): number[] => {
  if (clock.activePrep || clock.segmentCount >= clock.segmentTotal) return [];
  const gated = (due: number) =>
    clock.startGateAt ? Math.max(due, instantMs(clock.startGateAt)) : due;
  // The microphone opened when prep ended: only the clock's own start is ahead.
  if (clock.prepEndedAt)
    return [
      gated(
        dueThroughStops(
          clock,
          instantMs(clock.prepEndedAt),
          roundStartPolicy.microphoneLeadMs,
        ),
      ),
    ];
  const anchor =
    clock.segmentCount === 0 ? clock.startedAt : clock.lastSegment?.endedAt;
  if (!anchor) return [];
  const due = dueThroughStops(clock, instantMs(anchor), clock.countdownMs);
  // The microphone opens before the clock, and a gate may hold the clock past its due.
  return [
    ...(clock.countdownMs > 0
      ? [due - Math.min(roundStartPolicy.microphoneLeadMs, clock.countdownMs)]
      : []),
    gated(due),
  ];
};
const mediaCloseBoundaries = ({
  lastSegment,
  segmentCount,
  segmentTotal,
}: FloorClock): number[] =>
  lastSegment?.endedAt && segmentCount === segmentTotal
    ? [mediaWindowEndsAt(lastSegment.endedAt)]
    : [];
/** Every instant the committed clock next changes who may publish. */
export function floorBoundaries(clock: FloorClock): number[] {
  const last = clock.lastSegment;
  const prep = clock.activePrep;
  if (clock.hold)
    return clock.hold.resumesAt ? [instantMs(clock.hold.resumesAt)] : [];
  return [
    ...gapBoundaries(clock),
    ...(last?.endedAt === null ? [dueAt(last)] : []),
    // The holder's microphone closes when the interjection gives the floor back.
    ...(last?.endedAt === null && clock.interjection !== null
      ? [clock.interjection.endsAtMs]
      : []),
    ...(prep && clock.prepBudgetMs !== null
      ? [
          dueThroughStops(
            clock,
            instantMs(prep.startedAt),
            clock.prepBudgetMs - prep.consumedMs,
          ),
        ]
      : []),
    ...mediaCloseBoundaries(clock),
  ].filter(Number.isFinite);
}
/**
 * The committed instant the floor last changed, at or before `nowMs`: a clock
 * boundary that has passed, the last segment's own start or end (a yield
 * commits an end ahead of its boundary), prep ending, which opens the
 * microphone, or an interjection's grant. Null before anything has happened.
 */
export function floorDueAt(clock: FloorClock, nowMs: number): number | null {
  const last = clock.lastSegment;
  const passed = [
    ...floorBoundaries(clock),
    ...(last
      ? [
          instantMs(last.startedAt),
          ...(last.endedAt ? [instantMs(last.endedAt)] : []),
        ]
      : []),
    ...(clock.prepEndedAt ? [instantMs(clock.prepEndedAt)] : []),
    // Granting an interjection opens its holder's microphone.
    ...(clock.interjection ? [instantMs(clock.interjection.grantedAt)] : []),
  ].filter((at) => at <= nowMs);
  return passed.length ? Math.max(...passed) : null;
}
/** When running prep runs out, through the clock's closed stops. */
const prepDueAt = (clock: FloorClock) =>
  clock.activePrep && clock.prepBudgetMs !== null
    ? dueThroughStops(
        clock,
        instantMs(clock.activePrep.startedAt),
        clock.prepBudgetMs - clock.activePrep.consumedMs,
      )
    : null;
/**
 * The clock as time alone has moved it by `nowMs`: an open speech past its end
 * has ended then, and prep past its budget has ended then, though nothing was
 * committed. A held clock moves nothing.
 */
const settledAt = (clock: FloorClock, nowMs: number): FloorClock => {
  if (clock.hold) return clock;
  const last = clock.lastSegment;
  if (last?.endedAt === null && dueAt(last) <= nowMs)
    return settledAt(
      {
        ...clock,
        interjection: null,
        lastSegment: { ...last, endedAt: new Date(dueAt(last)).toISOString() },
      },
      nowMs,
    );
  const prepEnds = prepDueAt(clock);
  if (prepEnds !== null && prepEnds <= nowMs)
    return settledAt(
      {
        ...clock,
        activePrep: null,
        prepEndedAt: new Date(prepEnds).toISOString(),
      },
      nowMs,
    );
  return clock;
};
/**
 * The one answer to "when does who may speak next change": the first floor
 * boundary after `nowMs`, read from the clock as time alone has moved it.
 * Null when nothing ahead moves the floor without a command.
 */
export function nextFloorInstant(
  clock: FloorClock,
  nowMs: number,
): number | null {
  const ahead = floorBoundaries(settledAt(clock, nowMs)).filter(
    (at) => at > nowMs,
  );
  return ahead.length ? Math.min(...ahead) : null;
}
