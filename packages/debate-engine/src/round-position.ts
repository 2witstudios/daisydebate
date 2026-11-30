import type {
  HydratedSegment,
  RoundParticipantSeat,
  RoundPosition,
} from '@daisy/protocol/runtime';
import type { RoundLifecycleColumns } from '@daisy/protocol/round-lifecycle';
import type { RoundRules } from '@daisy/protocol/format';
import { advanceRoundClock } from './round-clock';
import { normalizeRoundClock } from './round-clock-state';
import {
  roundCommandOptions,
  type RoundCommandOption,
} from './round-command-legality';
import { positionAtState, roundPositionOf } from './round-position-projection';
export type { RoundPosition, RoundCommandOption };
/** Whether leaving forfeits to the other side, or is absence (TAB-6.8). */
export { forfeitsToOpponent } from './round-outcome';
/**
 * Who speaks for the record in a segment now (INTX-12), and whose microphone
 * is open, a judge holding an interjection included (INTJ-9): the rules the
 * server grants microphones by.
 */
export { microphoneHolders, speakingParticipants } from './round-speaking';

/** One authorized durable snapshot and explicit time; safe in the browser CSP. */
export const roundPositionAt = (input: {
  readonly round: RoundLifecycleColumns;
  readonly segments: readonly HydratedSegment[];
  readonly checkpoint: unknown;
  readonly rules: RoundRules;
  readonly nowMs: number;
}): RoundPosition =>
  positionAtState(normalizeRoundClock(input), input.rules, input.nowMs);

/**
 * What one seat reads at one instant: the position and the commands it is
 * offered, both from one advance of the clock, by the rule the engine enforces.
 */
export const roundControlsAt = (input: {
  /** The Round's lifecycle and whether its bots interject (BOTI-6). */
  readonly round: RoundLifecycleColumns & {
    readonly botInterjections: boolean;
  };
  readonly segments: readonly HydratedSegment[];
  readonly checkpoint: unknown;
  readonly rules: RoundRules;
  readonly participants: readonly RoundParticipantSeat[];
  readonly seat: RoundParticipantSeat;
  readonly nowMs: number;
}): {
  readonly position: RoundPosition;
  readonly options: readonly RoundCommandOption[];
} => {
  const { state } = advanceRoundClock(
    normalizeRoundClock(input),
    input.rules,
    input.nowMs,
  );
  return {
    position: roundPositionOf(state, input.nowMs, input.rules),
    options: roundCommandOptions({
      rules: input.rules,
      state,
      participants: input.participants,
      seat: input.seat,
      nowMs: input.nowMs,
      botInterjections: input.round.botInterjections,
    }),
  };
};
