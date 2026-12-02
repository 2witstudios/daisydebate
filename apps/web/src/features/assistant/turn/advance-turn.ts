import type { AssistantTurnEnd } from '@daisy/protocol/assistant-turn';
import type { ToolCall } from '../conversation/conversation';
import type {
  TurnBudget,
  TurnEffect,
  TurnEvent,
  TurnMove,
  TurnState,
} from './turn';

const ended = (
  reason: AssistantTurnEnd,
  held: readonly ToolCall[] = [],
): TurnMove => ({
  state: { phase: 'ended', reason },
  effects: [
    ...held.map((call): TurnEffect => ({ type: 'hold-call', call })),
    { type: 'end', reason },
  ],
});

const ignored = (state: TurnState): TurnMove => ({ state, effects: [] });

/** A turn begins by asking the model. */
export const startTurn = (): TurnMove => ({
  state: { phase: 'asking', step: 0 },
  effects: [{ type: 'ask-model' }],
});

/**
 * The turn's one transition: pure and total. Every call the model asked for
 * is answered exactly once, by running it or by holding it, so the
 * conversation never carries a call without a result. An event that does not
 * belong to the state it meets changes nothing.
 */
export function advanceTurn(
  state: TurnState,
  event: TurnEvent,
  budget: TurnBudget,
): TurnMove {
  if (state.phase === 'ended') return ignored(state);
  if (event.type === 'stopped')
    return ended(event.reason, state.phase === 'running' ? state.queue : []);
  if (state.phase === 'asking') {
    if (event.type === 'model-failed') return ended('failed');
    if (event.type !== 'model-answered') return ignored(state);
    if (event.calls.length === 0) return ended('answered');
    const queue = event.calls.slice(0, budget.maxCallsPerStep);
    return {
      state: { phase: 'running', step: state.step, queue },
      effects: [
        ...event.calls
          .slice(budget.maxCallsPerStep)
          .map((call): TurnEffect => ({ type: 'hold-call', call })),
        { type: 'run-call', call: queue[0]! },
      ],
    };
  }
  if (event.type !== 'call-settled') return ignored(state);
  const rest = state.queue.slice(1);
  // An action for the member ends the turn: nothing after it runs unseen.
  if (event.pending) return ended('awaiting-member', rest);
  if (rest.length > 0)
    return {
      state: { ...state, queue: rest },
      effects: [{ type: 'run-call', call: rest[0]! }],
    };
  return state.step + 1 >= budget.maxSteps
    ? ended('budget')
    : {
        state: { phase: 'asking', step: state.step + 1 },
        effects: [{ type: 'ask-model' }],
      };
}
