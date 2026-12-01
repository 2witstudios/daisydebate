import type {
  AssistantDecision,
  AssistantRefusal,
  AssistantTurnInput,
} from '@daisy/protocol/assistant-turn';
import {
  remember,
  urlsIn,
  type CallOutcome,
  type Conversation,
  type Message,
  type PendingAction,
} from '../conversation/conversation';

type Settlement = {
  readonly outcome: CallOutcome;
  readonly reason?: AssistantRefusal;
  readonly text: string;
};

/** What a pending action's call reads as once the member has decided. */
const settlementOf = (
  pending: PendingAction,
  decision: AssistantDecision,
): Settlement | 'run' => {
  if (pending.action.kind === 'confirmation')
    return decision === 'accepted'
      ? 'run'
      : {
          outcome: 'refused',
          text: 'The member declined. Do not ask again unless they bring it up.',
        };
  switch (decision) {
    case 'accepted':
      return {
        outcome: 'done',
        text: 'The member applied this change to the document.',
      };
    case 'declined':
      return {
        outcome: 'refused',
        text: 'The member discarded this change. Do not propose it again unless they ask.',
      };
    case 'stale':
      return {
        outcome: 'refused',
        reason: 'stale',
        text: 'The document changed before the change could be applied. Read it again and propose the change against its current lines.',
      };
  }
};

/** The conversation with the result of one call rewritten. */
export const settleCall = (
  conversation: Conversation,
  callId: string,
  settlement: Settlement & { readonly summary?: string },
): Conversation => ({
  ...conversation,
  messages: conversation.messages.map((message): Message =>
    message.role === 'tool' && message.callId === callId
      ? {
          role: 'tool',
          callId,
          tool: message.tool,
          summary: settlement.summary ?? message.summary,
          outcome: settlement.outcome,
          ...(settlement.reason ? { reason: settlement.reason } : {}),
          text: settlement.text,
        }
      : message,
  ),
});

/** What a call reads as when its turn died before answering it. */
const ORPHANED =
  'Not run: the turn stopped before this call was answered. Ask again if it is still needed.';

/**
 * The conversation with every call answered. A process that dies mid-turn
 * leaves the last saved step with calls that have no result, and a model
 * refuses a conversation like that. Each such call is answered here as held,
 * in the place its result belongs: after the results its step did get.
 */
export function settleOrphans(conversation: Conversation): Conversation {
  const answered = new Set(
    conversation.messages.flatMap((message) =>
      message.role === 'tool' ? [message.callId] : [],
    ),
  );
  if (
    conversation.messages.every(
      (message) =>
        message.role !== 'assistant' ||
        message.calls.every((call) => answered.has(call.id)),
    )
  )
    return conversation;
  const messages: Message[] = [];
  const held = (calls: readonly { id: string; name: string }[]): Message[] =>
    calls
      .filter((call) => !answered.has(call.id))
      .map((call) => ({
        role: 'tool',
        callId: call.id,
        tool: call.name,
        summary: '',
        outcome: 'refused',
        reason: 'held',
        text: ORPHANED,
      }));
  let open: readonly { id: string; name: string }[] = [];
  for (const message of conversation.messages) {
    // A step's results end where anything but a result follows them.
    if (message.role !== 'tool') {
      messages.push(...held(open));
      open = message.role === 'assistant' ? message.calls : [];
    }
    messages.push(message);
  }
  messages.push(...held(open));
  return { ...conversation, messages };
}

export type TurnBeginning = {
  readonly conversation: Conversation;
  /** Confirmed destructive calls, to run before the model is asked again. */
  readonly confirmed: readonly PendingAction[];
  /** False when there is nothing for the model to answer. */
  readonly proceed: boolean;
};

/**
 * The conversation as a turn finds it once the member's input is taken in.
 * Every pending action is settled here: decided as the member said, or
 * declined when they said nothing about it or sent a message instead. So a
 * conversation never carries a pending action into the model's next answer.
 */
export function beginTurn(
  conversation: Conversation,
  input: Exclude<AssistantTurnInput, { readonly kind: 'reset' }>,
): TurnBeginning {
  const decisions = new Map(
    input.kind === 'decisions'
      ? input.decisions.map((one) => [one.actionId, one.decision] as const)
      : [],
  );
  const confirmed: PendingAction[] = [];
  let next: Conversation = { ...settleOrphans(conversation), pending: [] };
  for (const pending of conversation.pending) {
    const settlement = settlementOf(
      pending,
      decisions.get(pending.action.actionId) ?? 'declined',
    );
    if (settlement === 'run') confirmed.push(pending);
    else next = settleCall(next, pending.callId, settlement);
  }
  if (input.kind === 'decisions')
    return {
      conversation: next,
      confirmed,
      proceed: conversation.pending.length > 0,
    };
  return {
    conversation: remember(
      {
        ...next,
        messages: [...next.messages, { role: 'member', text: input.text }],
      },
      { urls: urlsIn(input.text) },
    ),
    confirmed,
    proceed: true,
  };
}
