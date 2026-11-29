import type { AssistantTurnEnd } from '@daisy/protocol/assistant-turn';
import type { ToolCall } from '../conversation/conversation';

/** What bounds one turn. The numbers come from the place's profile. */
export type TurnBudget = {
  /** Model calls one turn may make. */
  readonly maxSteps: number;
  /** Tool calls one model answer may ask for; the rest are held. */
  readonly maxCallsPerStep: number;
};

/**
 * Where a turn is. It is asking the model, running the calls the model asked
 * for one at a time, or over. `awaiting` says a call of this step left an
 * action for the member, so the turn ends when the step does.
 */
export type TurnState =
  | { readonly phase: 'asking'; readonly step: number }
  | {
      readonly phase: 'running';
      readonly step: number;
      readonly queue: readonly ToolCall[];
    }
  | { readonly phase: 'ended'; readonly reason: AssistantTurnEnd };

/** What happened, as the turn's runner reports it. */
export type TurnEvent =
  | { readonly type: 'model-answered'; readonly calls: readonly ToolCall[] }
  | { readonly type: 'model-failed' }
  /** The first queued call finished; `pending` when it left an action for the member. */
  | { readonly type: 'call-settled'; readonly pending: boolean }
  /** The member cancelled, or the turn's deadline passed. */
  | { readonly type: 'stopped'; readonly reason: 'cancelled' | 'budget' };

/** What the runner does next. `hold-call` answers a call without running it. */
export type TurnEffect =
  | { readonly type: 'ask-model' }
  | { readonly type: 'run-call'; readonly call: ToolCall }
  | { readonly type: 'hold-call'; readonly call: ToolCall }
  | { readonly type: 'end'; readonly reason: AssistantTurnEnd };

export type TurnMove = {
  readonly state: TurnState;
  readonly effects: readonly TurnEffect[];
};
