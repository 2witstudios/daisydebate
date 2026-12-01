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

type Lapse = RoundControl['lapses'][number];

const pauseAt = (step: RoundStep, rules: RoundRules, lapse: Lapse) =>
  incidentStep(step, rules, {
    kind: 'pause',
    atMs: instantMs(lapse.from),
    cause: 'control_unreachable',
    confirmedUntilMs:
      lapse.confirmedUntil === null ? null : instantMs(lapse.confirmedUntil),
  });

/** A finished hold already spans the lapse: the Round was held through it. */
const heldThrough = (step: RoundStep, fromMs: number) =>
  clockOf(step).checkpoint.clock_stops.some(
    (stop) => instantMs(stop.from) <= fromMs && fromMs <= instantMs(stop.to),
  );

/**
 * One lapse's hold, taken on the Round as the lapses before it left it. A lapse a
 * finished hold spans, or one older than the hold now in force, is over.
 */
const holdThrough = (
  step: RoundStep,
  rules: RoundRules,
  lapse: Lapse,
): RoundStep => {
  const clock = clockOf(step);
  const fromMs = instantMs(lapse.from);
  if (!isRoundRunning(clock.lifecycle.status) || heldThrough(step, fromMs))
    return step;
  const { incident } = clock.checkpoint;
  const holdAgain = (held: RoundStep) =>
    clockOf(held).checkpoint.incident.phase === 'paused'
      ? holdThrough(held, rules, lapse)
      : held;
  switch (incident.phase) {
    case 'none':
      return holdAgain(pauseAt(step, rules, lapse));
    case 'paused': {
      // Only the clock resumes a control hold, and only from a lapse it is holding.
      if (
        incident.cause !== 'control_unreachable' ||
        fromMs < instantMs(incident.since) ||
        lapse.to === null
      )
        return step;
      const backMs = instantMs(lapse.to);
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
      return fromMs < beganMs ? step : holdAgain(pauseAt(step, rules, lapse));
    }
  }
};

/**
 * A Round runs only while web governs it (LAUNCH-8.1, ADR 0968, on ADR 0943's
 * governance). Nothing moves a Round while no web process governs, so each lapse
 * is a platform incident held from the lapse instant (`control_unreachable`): the
 * clock catches up to that instant and stops there, and the held speaker's time
 * runs from their last audio confirmed before it (ADR 0110). Once web governs
 * again, the hold counts down from the instant it returned, or, past the recovery
 * bound, ends the Round as the platform's (LAUNCH-8.2). The lapses are the
 * database's own reading, so no caller's clock decides whether one is in
 * progress. Pure and total.
 */
export const controlHold = (
  step: RoundStep,
  rules: RoundRules,
  control: RoundControl,
): RoundStep =>
  control.lapses.reduce((held, lapse) => holdThrough(held, rules, lapse), step);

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
  const held = controlHold(stepFrom(state), rules, control);
  return followedBy(held, stepRound(held.state, rules, event));
};
