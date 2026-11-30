import { instantMs } from '@daisy/clock/instant';
import type { RoundRules } from '@daisy/protocol/format';
import { isRoundRunning } from '@daisy/protocol/round';
import { roundIncidentPolicy } from '@daisy/protocol/round-incident-policy';
import type { RoundControl } from '@daisy/protocol/runtime';
import { incidentStep, stepRound, type RoundEvent } from './round-engine';
import {
  clockOf,
  stepFrom,
  type RoundState,
  type RoundStep,
} from './round-step';

/** A span in which no web governed: `toMs` null while it lasts. */
type Lapse = { readonly fromMs: number; readonly toMs: number | null };

/**
 * The lapses a step at `atMs` must honour, oldest first: every one web came
 * back from, then governance run out by then (a lapse still in progress).
 */
export const lapsesAt = (
  control: RoundControl,
  atMs: number,
): readonly Lapse[] => {
  const { governedUntil, lapses } = control;
  const ended = lapses.map((lapse) => ({
    fromMs: instantMs(lapse.from),
    toMs: instantMs(lapse.to),
  }));
  return governedUntil !== null && instantMs(governedUntil) <= atMs
    ? [...ended, { fromMs: instantMs(governedUntil), toMs: null }]
    : ended;
};

const pauseAt = (
  step: RoundStep,
  rules: RoundRules,
  control: RoundControl,
  lapse: Lapse,
) =>
  incidentStep(step, rules, {
    kind: 'pause',
    atMs: lapse.fromMs,
    cause: 'control_unreachable',
    confirmedUntilMs:
      control.confirmedUntil === null
        ? null
        : instantMs(control.confirmedUntil),
  });

/** A finished hold already spans the lapse: the Round was held through it. */
const heldThrough = (step: RoundStep, fromMs: number) =>
  clockOf(step).checkpoint.clock_stops.some(
    (stop) => instantMs(stop.from) <= fromMs && fromMs <= instantMs(stop.to),
  );

/**
 * A Round runs only while web governs it (LAUNCH-8.1, ADR 0943's governance).
 * Nothing moves a Round while no web process governs, so a lapse is a platform
 * incident held from the lapse instant (`control_unreachable`): the clock catches
 * up to that instant and stops there, and the held speaker's time runs from their
 * last confirmed audio (ADR 0110). Once web governs again, the hold counts down
 * from the instant it returned, or, past the recovery bound, ends the Round as
 * the platform's (LAUNCH-8.2). Pure and total: a Round held through the lapse
 * already, or held for another cause, is left as it is, and so is a lapse that
 * ended before a countdown began.
 */
export const controlHold = (
  step: RoundStep,
  rules: RoundRules,
  control: RoundControl,
  atMs: number,
): RoundStep =>
  lapsesAt(control, atMs).reduce(
    (held, lapse) => holdThrough(held, rules, control, lapse),
    step,
  );

/** One lapse's hold, taken on the Round as the lapses before it left it. */
const holdThrough = (
  step: RoundStep,
  rules: RoundRules,
  control: RoundControl,
  lapse: Lapse,
): RoundStep => {
  const clock = clockOf(step);
  if (!isRoundRunning(clock.lifecycle.status)) return step;
  const { fromMs } = lapse;
  const { incident } = clock.checkpoint;
  const holdAgain = (held: RoundStep) =>
    clockOf(held).checkpoint.incident.phase === 'paused'
      ? holdThrough(held, rules, control, lapse)
      : held;
  switch (incident.phase) {
    case 'none':
      return heldThrough(step, fromMs)
        ? step
        : holdAgain(pauseAt(step, rules, control, lapse));
    case 'paused': {
      if (incident.cause !== 'control_unreachable' || lapse.toMs === null)
        return step;
      const backMs = lapse.toMs;
      return backMs - instantMs(incident.since) >=
        roundIncidentPolicy.recoveryBoundMs
        ? incidentStep(step, rules, { kind: 'end', atMs: backMs })
        : incidentStep(step, rules, {
            kind: 'begin_resume',
            atMs: backMs,
            countdownMs: roundIncidentPolicy.resumeCountdownMs,
          });
    }
    case 'resuming': {
      // Every countdown begins while web governs, so a lapse from before it began is over.
      const beganMs =
        instantMs(incident.until) - roundIncidentPolicy.resumeCountdownMs;
      return fromMs < beganMs
        ? step
        : holdAgain(pauseAt(step, rules, control, lapse));
    }
  }
};

/** The instant an event happens at. */
const eventAtMs = (event: RoundEvent): number =>
  event.kind === 'start_gate'
    ? event.gate.atMs
    : event.kind === 'incident'
      ? event.incident.atMs
      : event.atMs;

/** Two steps in order, as one: the second began from the first's state. */
const followedBy = (first: RoundStep, second: RoundStep): RoundStep => ({
  state: second.state,
  changes: [...first.changes, ...second.changes],
  effects: [...first.effects, ...second.effects],
  releasedMembers: [...first.releasedMembers, ...second.releasedMembers],
  finalPlayedEnd: second.finalPlayedEnd ?? first.finalPlayedEnd,
});

/**
 * One event on a Round as web governed it: any control hold first, so no event
 * after a lapse can move the clock across it, then the event itself.
 */
export const stepGovernedRound = (
  state: RoundState,
  rules: RoundRules,
  control: RoundControl,
  event: RoundEvent,
): RoundStep => {
  const held = controlHold(stepFrom(state), rules, control, eventAtMs(event));
  return followedBy(held, stepRound(held.state, rules, event));
};
