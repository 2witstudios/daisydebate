import type {
  AssistantConversationView,
  AssistantDecision,
  AssistantPendingAction,
  AssistantRefusal,
  AssistantTurnEvent,
} from '@daisy/protocol/assistant-turn';

/** One line of what a tool did, as the panel shows it. */
export type PanelActivity = {
  readonly callId: string;
  readonly tool: string;
  readonly summary: string;
  readonly outcome: 'running' | 'done' | 'refused' | 'failed' | 'pending';
  readonly reason?: AssistantRefusal;
};

/** One part of an answer, in the order it happened. */
export type PanelPart =
  | { readonly kind: 'text'; readonly text: string }
  | ({ readonly kind: 'tool' } & PanelActivity);

export type PanelEntry =
  | { readonly from: 'member'; readonly text: string }
  | { readonly from: 'assistant'; readonly parts: readonly PanelPart[] };

type Answer = Extract<PanelEntry, { from: 'assistant' }>;

/** What the panel says under the thread when a turn did not simply answer. */
export type PanelNotice =
  'failed' | 'busy' | 'budget' | 'cancelled' | 'limit' | 'unavailable';

/**
 * Everything the Assistant's panel shows. `standing` is whether the
 * conversation has been read; `turn` is whether one is running. A pending
 * action waits in `pending` until the member decides it, and the decisions
 * are sent together once each has one.
 */
export type PanelState = {
  readonly standing: 'loading' | 'ready' | 'unavailable';
  readonly entries: readonly PanelEntry[];
  readonly pending: readonly AssistantPendingAction[];
  readonly decisions: Readonly<Record<string, AssistantDecision>>;
  readonly turn: 'idle' | 'running';
  readonly notice: PanelNotice | null;
};

export const initialPanelState: PanelState = {
  standing: 'loading',
  entries: [],
  pending: [],
  decisions: {},
  turn: 'idle',
  notice: null,
};

export type PanelEvent =
  | {
      readonly type: 'conversation-read';
      readonly view: AssistantConversationView;
    }
  | { readonly type: 'conversation-unavailable' }
  | { readonly type: 'message-sent'; readonly text: string }
  | { readonly type: 'decisions-sent' }
  | { readonly type: 'turn-event'; readonly event: AssistantTurnEvent }
  /** The turn request was refused before it began, by HTTP status. */
  | { readonly type: 'turn-refused'; readonly status: number }
  /** The stream ended without saying how the turn ended. */
  | { readonly type: 'stream-broke' }
  | {
      readonly type: 'decided';
      readonly actionId: string;
      readonly decision: AssistantDecision;
    }
  | { readonly type: 'reset' };

const endNotice: Readonly<Record<string, PanelNotice | null>> = {
  answered: null,
  'awaiting-member': null,
  budget: 'budget',
  cancelled: 'cancelled',
  failed: 'failed',
};

const refusalNotice = (status: number): PanelNotice =>
  status === 409
    ? 'busy'
    : status === 429
      ? 'limit'
      : status === 404
        ? 'unavailable'
        : 'failed';

/** The entries with the Assistant's answer in progress changed by `change`. */
const answering = (
  entries: readonly PanelEntry[],
  change: (parts: readonly PanelPart[]) => readonly PanelPart[],
): readonly PanelEntry[] => {
  const last = entries.at(-1);
  const open: Answer =
    last?.from === 'assistant' ? last : { from: 'assistant', parts: [] };
  return [
    ...(last?.from === 'assistant' ? entries.slice(0, -1) : entries),
    { from: 'assistant', parts: change(open.parts) },
  ];
};

/** The tool parts changed by `change`; words are left as they are. */
const tools = (
  parts: readonly PanelPart[],
  change: (part: Extract<PanelPart, { kind: 'tool' }>) => PanelPart,
) => parts.map((part) => (part.kind === 'tool' ? change(part) : part));

/** A turn that stopped leaves no tool looking as if it were still running. */
const settled = (entries: readonly PanelEntry[]): readonly PanelEntry[] =>
  entries.map((entry) =>
    entry.from === 'assistant' &&
    entry.parts.some(
      (part) => part.kind === 'tool' && part.outcome === 'running',
    )
      ? {
          ...entry,
          parts: tools(entry.parts, (part) =>
            part.outcome === 'running' ? { ...part, outcome: 'failed' } : part,
          ),
        }
      : entry,
  );

function turnEvent(state: PanelState, event: AssistantTurnEvent): PanelState {
  switch (event.type) {
    case 'turn-started':
    case 'waiting':
    case 'drive-changed':
      return state;
    case 'text':
      return {
        ...state,
        // Words run on in the part they started; after a tool they start a new one.
        entries: answering(state.entries, (parts) => {
          const last = parts.at(-1);
          return last?.kind === 'text'
            ? [
                ...parts.slice(0, -1),
                { kind: 'text', text: last.text + event.text },
              ]
            : [...parts, { kind: 'text', text: event.text }];
        }),
      };
    case 'tool-started':
      return {
        ...state,
        entries: answering(state.entries, (parts) => [
          ...parts.filter(
            (part) => part.kind !== 'tool' || part.callId !== event.callId,
          ),
          {
            kind: 'tool',
            callId: event.callId,
            tool: event.tool,
            summary: event.summary,
            outcome: 'running',
          },
        ]),
      };
    case 'tool-finished':
      return {
        ...state,
        entries: answering(state.entries, (parts) =>
          tools(parts, (part) =>
            part.callId === event.callId
              ? {
                  ...part,
                  summary: event.summary || part.summary,
                  outcome: event.outcome,
                  ...(event.reason ? { reason: event.reason } : {}),
                }
              : part,
          ),
        ),
      };
    case 'action':
      return {
        ...state,
        pending: [...state.pending, event.action],
        entries: answering(state.entries, (parts) =>
          tools(parts, (part) =>
            part.outcome === 'running' ? { ...part, outcome: 'pending' } : part,
          ),
        ),
      };
    case 'turn-ended':
      return {
        ...state,
        turn: 'idle',
        notice: endNotice[event.reason] ?? null,
        entries: settled(state.entries),
      };
  }
}

/**
 * The panel's one transition: pure and total. It folds the conversation as
 * read, what the member sends and decides, and each event of a turn's stream
 * into what the panel shows.
 */
export function reducePanel(state: PanelState, event: PanelEvent): PanelState {
  switch (event.type) {
    case 'conversation-read':
      // A read that lands while a turn runs would erase what is streaming.
      return state.turn === 'running'
        ? state
        : {
            ...state,
            standing: 'ready',
            entries: event.view.entries,
            pending: event.view.pending,
            decisions: {},
          };
    case 'conversation-unavailable':
      return state.standing === 'loading'
        ? { ...state, standing: 'unavailable' }
        : state;
    case 'message-sent':
      return {
        ...state,
        turn: 'running',
        notice: null,
        // A message sent while actions wait declines them, as the server does.
        pending: [],
        decisions: {},
        entries: [...state.entries, { from: 'member', text: event.text }],
      };
    case 'decisions-sent':
      return {
        ...state,
        turn: 'running',
        notice: null,
        pending: [],
        decisions: {},
      };
    case 'turn-event':
      return turnEvent(state, event.event);
    case 'turn-refused':
      return {
        ...state,
        turn: 'idle',
        notice: refusalNotice(event.status),
        entries: settled(state.entries),
      };
    case 'stream-broke':
      return state.turn === 'running'
        ? {
            ...state,
            turn: 'idle',
            notice: 'failed',
            entries: settled(state.entries),
          }
        : state;
    case 'decided':
      return state.pending.some((one) => one.actionId === event.actionId)
        ? {
            ...state,
            decisions: { ...state.decisions, [event.actionId]: event.decision },
          }
        : state;
    case 'reset':
      return { ...initialPanelState, standing: 'ready' };
  }
}

/** The decisions to send, once every pending action has one; otherwise null. */
export const decisionsReady = (
  state: PanelState,
):
  | readonly {
      readonly actionId: string;
      readonly decision: AssistantDecision;
    }[]
  | null =>
  state.pending.length > 0 &&
  state.turn === 'idle' &&
  state.pending.every((one) => state.decisions[one.actionId] !== undefined)
    ? state.pending.map((one) => ({
        actionId: one.actionId,
        decision: state.decisions[one.actionId] ?? 'declined',
      }))
    : null;

/** What a notice says to the member. */
export const noticeText: Readonly<Record<PanelNotice, string>> = {
  failed:
    'The Assistant could not finish. Nothing more was changed. Try again.',
  busy: 'The Assistant is still working on your last message.',
  budget:
    'The Assistant stopped at its limit for one turn. Ask it to continue.',
  cancelled: 'Stopped.',
  limit: 'You have reached today’s limit for the Assistant.',
  unavailable: 'The Assistant is not available right now.',
};
