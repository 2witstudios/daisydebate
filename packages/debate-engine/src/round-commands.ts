import { instantMs } from '@daisy/clock/instant';
import { createInvariantError } from '@daisy/errors';
import { heldSeatsComplete } from '@daisy/protocol/format-seating';
import {
  clockStopsOf,
  isAbsentSeat,
  prepConsumedOf,
} from '@daisy/protocol/round';
import { otherSide, sameSeat, seatOrder } from '@daisy/protocol/seats';
import type { InterjectionKind } from '@daisy/protocol/interjection';
import { runningMs } from '@daisy/protocol/clock-stops';
import { winnerOutcome } from '@daisy/protocol/round-outcome';
import type {
  RoundCommand,
  RoundParticipantSeat,
} from '@daisy/protocol/runtime';
import type { RoundRules } from '@daisy/protocol/format';
import type { RoundOutcome } from '@daisy/protocol/round-outcome';
import { completedLifecycle, debateHasEnded } from './round-clock-state';
import { closeClockSegment } from './round-clock-transition';
import {
  debateSideOf,
  kindsAnsweredNow,
  roundCommandRefusal,
  type RoundCommandFacts,
  type RoundCommandRefusal,
} from './round-command-legality';
import { yieldSegment } from './round-yield';
import { speakingParticipants } from './round-speaking';
import {
  clearInterjectionAt,
  declineRequestsAt,
  dropSeatAt,
  endInterjectionAt,
  grantFloorAt,
  recordHolderOf,
  requestFloorAt,
  withdrawRequestAt,
} from './round-interjection';
import { debateInvariantIds } from './invariant-ids';
import { invariant, refuse } from './round-refusals';
import {
  clockOf,
  emit,
  record,
  release,
  settleFinalEnd,
  take,
  withCheckpoint,
  withLifecycle,
  type RoundStep,
} from './round-step';

/** Who acts, when, under which rules: the facts a step reads besides the Round itself. */
export type StepFacts = {
  readonly rules: RoundRules;
  readonly actorId: string | null;
  readonly now: number;
};

const iso = (ms: number): string => new Date(ms).toISOString();

/** The seat an actor holds in this Round, if any. */
const seatOf = (
  step: RoundStep,
  actorId: string | null,
): RoundParticipantSeat | null =>
  actorId === null
    ? null
    : (step.state.cast.find((seat) => seat.actorId === actorId) ?? null);

/** Every declared seat is held exactly once, and no other (ADR 0058 §8). */
export const assertSeatCompleteness = (
  step: RoundStep,
  rules: RoundRules,
): void => {
  if (
    !heldSeatsComplete(
      rules,
      step.state.cast.map((participant) => participant.seat),
    )
  )
    throw createInvariantError(
      debateInvariantIds.seatCompleteness,
      'The held seats are not exactly the seats the rules declare',
    );
};

/** Closes one open segment at `at`, through the clock's own primitive. */
export const closeSegmentAt = (
  step: RoundStep,
  rules: RoundRules,
  sequence: number,
  at: number,
): RoundStep =>
  take(step, rules, closeClockSegment(clockOf(step), rules, sequence, at));

/** Only an opening Round starts; the clock anchors here. */
export const startRound = (step: RoundStep, f: StepFacts): RoundStep => {
  if (clockOf(step).lifecycle.status !== 'opening')
    refuse('CONFLICT', 'Only an opening round starts');
  assertSeatCompleteness(step, f.rules);
  return emit(withLifecycle(step, { status: 'active', startedAtMs: f.now }), {
    kind: 'round_started',
    at: iso(f.now),
  });
};

/**
 * Prep, called by either debater of the side that speaks next (INTX-2):
 * during the previous segment it waits and starts the instant that segment
 * ends; in the gap it starts now. Legality has admitted it.
 */
const startPrep = (step: RoundStep, f: StepFacts): RoundStep => {
  const side = debateSideOf(seatOf(step, f.actorId));
  if (side === null) refuse('CONFLICT', 'Prep belongs to a seated debater');
  const live = clockOf(step).rows.some((row) => row.endedAtMs === null);
  if (live) return withCheckpoint(step, { prep: { phase: 'called', side } });
  // Prep supersedes the rest of the countdown, and closes the microphone the
  // gate waited for: the next start gates afresh.
  return emit(
    withCheckpoint(step, {
      prep: { phase: 'running', side, started_at: iso(f.now) },
      start_gate: null,
    }),
    { kind: 'prep_started', side, at: iso(f.now) },
  );
};

/** The side takes back prep it called; the segment it waited on runs on. */
const cancelPrep = (step: RoundStep): RoundStep =>
  withCheckpoint(step, { prep: { phase: 'idle' } });

/** Running prep folded into the side's consumption at `atMs`, and its lead begun. */
const endPrepAt = (step: RoundStep, rules: RoundRules, atMs: number) => {
  const { checkpoint } = clockOf(step);
  const { prep } = checkpoint;
  if (prep.phase !== 'running')
    invariant(
      debateInvariantIds.startSpeechRequiresPrep,
      'A speech opens out of the prepping side’s prep',
    );
  const elapsed = runningMs(
    instantMs(prep.started_at),
    atMs,
    clockStopsOf(checkpoint),
  );
  const budget = rules.inRoundPrep?.budgetMsPerSide ?? 0;
  return withCheckpoint(step, {
    prep_consumed_ms: {
      ...checkpoint.prep_consumed_ms,
      [prep.side]: Math.min(
        budget,
        prepConsumedOf(checkpoint, prep.side) + Math.max(0, elapsed),
      ),
    },
    prep: { phase: 'lead', ended_at: iso(atMs) },
  });
};

/**
 * Ending prep folds elapsed into it. The speech opens one microphone lead later, on the
 * clock, so capture has the speaker before their first word and prep stays private.
 */
const startSpeech = (step: RoundStep, f: StepFacts): RoundStep =>
  endPrepAt(step, f.rules, f.now);

/** Who speaks in the open segment changed now; its clock runs on. */
const speakersChanged = (
  step: RoundStep,
  sequence: number,
  atMs: number,
  poiHolder: string | null,
  absent?: readonly string[],
): RoundStep =>
  record(step, {
    kind: 'speakers',
    sequence,
    atMs,
    poiHolder,
    ...(absent === undefined ? {} : { absent }),
  });

/** The seat order requests tie-break by (INTJ-2): competitors, the moderator, then judges. */
const seatRank =
  (step: RoundStep, rules: RoundRules) =>
  (participantId: string): number => {
    const order = seatOrder(rules.sides);
    const seats = [...step.state.cast].sort((a, b) => order(a.seat, b.seat));
    return seats.findIndex((seat) => seat.id === participantId);
  };

/** A seat asks for the floor; legality admitted it, and auto grant may give it at once. */
const requestFloor = (
  step: RoundStep,
  f: StepFacts,
  kind: InterjectionKind,
): RoundStep => {
  const seat = seatOf(step, f.actorId);
  // Legality admits only a seated asker; anything else changes nothing.
  if (seat === null) return step;
  return take(
    step,
    f.rules,
    requestFloorAt(
      clockOf(step),
      f.rules,
      seat.id,
      kind,
      f.now,
      seatRank(step, f.rules),
    ),
  );
};

const withdrawRequest = (step: RoundStep, f: StepFacts): RoundStep => {
  const seat = seatOf(step, f.actorId);
  if (seat === null) return step;
  return take(step, f.rules, {
    state: withdrawRequestAt(clockOf(step), f.rules, seat.id, f.now),
    changes: [],
  });
};

const grantFloor = (
  step: RoundStep,
  f: StepFacts,
  requesterId: string,
): RoundStep =>
  take(step, f.rules, grantFloorAt(clockOf(step), f.rules, requesterId, f.now));

/** The granter declines every request of the kinds they answer. */
const declineRequests = (step: RoundStep, f: StepFacts): RoundStep =>
  take(step, f.rules, {
    state: declineRequestsAt(
      clockOf(step),
      f.rules,
      kindsAnsweredNow(factsOf(step, f)),
      f.now,
    ),
    changes: [],
  });

/** The floor is its owner's alone again, or the next queued asker's. */
const endInterjection = (step: RoundStep, f: StepFacts): RoundStep =>
  take(step, f.rules, endInterjectionAt(clockOf(step), f.rules, f.now));

/** Whether every segment has closed: the debate is over and only its result is left. */
export const debateIsOver = (step: RoundStep, rules: RoundRules): boolean =>
  debateHasEnded(clockOf(step), rules.segments.length);

/** Close actual played capture authority for either terminal decision. */
export function closePlayedRound(step: RoundStep, f: StepFacts): RoundStep {
  const open = clockOf(step).rows.find((row) => row.endedAtMs === null);
  let closed =
    open === undefined
      ? step
      : closeSegmentAt(step, f.rules, open.sequence, f.now);
  const { incident, clock_stops } = clockOf(closed).checkpoint;
  if (incident.phase !== 'none')
    closed = record(
      withCheckpoint(closed, {
        incident: { phase: 'none' },
        clock_stops: [...clock_stops, { from: incident.since, to: iso(f.now) }],
      }),
      { kind: 'incident', change: { kind: 'ended', at: iso(f.now) } },
    );
  closed = withCheckpoint(closed, {
    prep: { phase: 'idle' },
    interjection: { phase: 'none' },
  });
  const lastPlayed = clockOf(closed).rows.at(-1)?.endedAtMs;
  return lastPlayed === undefined || lastPlayed === null
    ? closed
    : settleFinalEnd(closed, iso(lastPlayed));
}

export const completeWith = (
  step: RoundStep,
  f: StepFacts,
  outcome: RoundOutcome | null,
): RoundStep =>
  emit(
    withLifecycle(
      step,
      completedLifecycle(clockOf(step).lifecycle, outcome, f.now),
    ),
    { kind: 'round_completed', outcome, at: iso(f.now) },
  );

/**
 * Forfeiting closes the round with the other side's win; legality admits it
 * only in a two-sided Round decided by a winner. Once the debate
 * is over the Round waits for its ballot, so leaving has nothing left to forfeit
 * and must not pre-empt the judges (ADR 0070). The step advances the clock
 * first, so a segment that ran out with no tick persisted counts as closed.
 */
const forfeit = (step: RoundStep, f: StepFacts): RoundStep => {
  const side = debateSideOf(seatOf(step, f.actorId));
  if (side === null) refuse('CONFLICT', 'A seated debater forfeits');
  // A forfeit in the opening stands as a result, with no resolution before a
  // reveal; the record needs a start, so the Round starts and ends here.
  const started =
    clockOf(step).lifecycle.status === 'opening' ? startRound(step, f) : step;
  return completeWith(
    closePlayedRound(started, f),
    f,
    winnerOutcome(otherSide(f.rules.sides, side)),
  );
};

/**
 * Leaving a Round no forfeit ends (TAB-6.8): the seat is absent from now on
 * and the Room holds its member no longer. The clock runs on, and attendance
 * decides each of its speeches on who is present, abandoning the Round only
 * once no speaking seat is. What the seat held goes with it (INTX-4, INTX-12):
 * its request sits down, an interjection it was giving ends, it speaks in the
 * live segment no more, and prep its side can no longer end ends now.
 */
const leave = (step: RoundStep, f: StepFacts): RoundStep => {
  const seat = seatOf(step, f.actorId);
  if (seat === null) refuse('CONFLICT', 'A seated competitor leaves');
  const { checkpoint, rows } = clockOf(step);
  const absent = [...(checkpoint.absent_participant_ids ?? []), seat.id];
  let next = withCheckpoint(step, { absent_participant_ids: absent });
  const open = rows.find((row) => row.endedAtMs === null);
  const interjection = checkpoint.interjection;
  if (open !== undefined) {
    const speak = f.rules.segments[open.sequence]?.speak;
    const speakerLeft =
      speak?.rights === 'one' && sameSeat(speak.seat, seat.seat);
    // An interjection ends with its holder or its floor's owner; a request sits
    // down with its asker, and no cooldown follows a seat that is gone.
    next = take(
      next,
      f.rules,
      speakerLeft
        ? clearInterjectionAt(clockOf(next), f.rules, f.now)
        : dropSeatAt(clockOf(next), f.rules, seat.id, f.now),
    );
    const after = clockOf(next).checkpoint.interjection;
    // Who speaks changes only if the seat leaving was speaking.
    const wasSpeaking = speakingParticipants(
      f.rules,
      step.state.cast,
      open.sequence,
      recordHolderOf(interjection),
      checkpoint.absent_participant_ids ?? [],
    ).includes(seat.id);
    if (wasSpeaking)
      next = speakersChanged(
        next,
        open.sequence,
        f.now,
        recordHolderOf(after),
        absent,
      );
  }
  const { prep } = checkpoint;
  const side = debateSideOf(seat);
  // Only a present person can end prep; a bot partner never does (INTX-4).
  const sideRemains = step.state.cast.some(
    (other) =>
      other.id !== seat.id &&
      other.kind === 'human' &&
      debateSideOf(other) === side &&
      !isAbsentSeat({ absent_participant_ids: absent }, other.id),
  );
  if (!sideRemains && 'side' in prep && prep.side === side)
    next =
      prep.phase === 'called'
        ? cancelPrep(next)
        : endPrepAt(next, f.rules, f.now);
  return release(next, seat.actorId);
};

/** What legality reads of this step, for this actor, now. */
const factsOf = (step: RoundStep, f: StepFacts): RoundCommandFacts => ({
  rules: f.rules,
  state: clockOf(step),
  participants: step.state.cast,
  seat: seatOf(step, f.actorId),
  nowMs: f.now,
  botInterjections: step.state.botInterjections,
});

const raise = (refusal: RoundCommandRefusal): never =>
  refusal.kind === 'conflict'
    ? refuse('CONFLICT', refusal.message)
    : invariant(refusal.id, refusal.message);

/** Applies one legal command, or throws; the Round it was given is never touched. */
export const applyRoundCommand = (
  step: RoundStep,
  f: StepFacts,
  command: RoundCommand,
): RoundStep => {
  const refusal = roundCommandRefusal(factsOf(step, f), command);
  if (refusal !== null) raise(refusal);
  switch (command.type) {
    case 'start_prep':
      return startPrep(step, f);
    case 'cancel_prep':
      return cancelPrep(step);
    case 'start_speech':
      return startSpeech(step, f);
    case 'yield':
      return yieldSegment(step, f);
    case 'request_floor':
      return requestFloor(step, f, command.kind);
    case 'withdraw_request':
      return withdrawRequest(step, f);
    case 'grant_floor':
      return grantFloor(step, f, command.requesterParticipantId);
    case 'decline_requests':
      return declineRequests(step, f);
    case 'end_interjection':
      return endInterjection(step, f);
    case 'forfeit':
      return forfeit(step, f);
    case 'leave':
      return leave(step, f);
  }
};
