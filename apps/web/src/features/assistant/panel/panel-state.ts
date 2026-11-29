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

export type PanelEntry =
  | { readonly from: 'member'; readonly text: string }
  | {
      readonly from: 'assistant';
      readonly text: string;
      readonly activity: readonly PanelActivity[];
    };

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
  change: (
    entry: Extract<PanelEntry, { from: 'assistant' }>,
  ) => Extract<PanelEntry, { from: 'assistant' }>,
): readonly PanelEntry[] => {
  const last = entries.at(-1);
  const open =
    last?.from === 'assistant'
      ? last
      : ({ from: 'assistant', text: '', activity: [] } as const);
  return [
    ...(last?.from === 'assistant' ? entries.slice(0, -1) : entries),
    change(open),
  ];
};

/** A turn that stopped leaves no tool looking as if it were still running. */
const settled = (entries: readonly PanelEntry[]): readonly PanelEntry[] =>
  entries.map((entry) =>
    entry.from === 'assistant' &&
    entry.activity.some((one) => one.outcome === 'running')
      ? {
          ...entry,
          activity: entry.activity.map((one) =>
            one.outcome === 'running'
              ? { ...one, outcome: 'failed' as const }
              : one,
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
        entries: answering(state.entries, (entry) => ({
          ...entry,
          text: entry.text + event.text,
        })),
      };
    case 'tool-started':
      return {
        ...state,
        entries: answering(state.entries, (entry) => ({
          ...entry,
          // Words written after this tool start a new paragraph.
          text:
            entry.text === '' || entry.text.endsWith('\n\n')
              ? entry.text
              : `${entry.text}\n\n`,
          activity: [
            ...entry.activity.filter((one) => one.callId !== event.callId),
            {
              callId: event.callId,
              tool: event.tool,
              summary: event.summary,
              outcome: 'running',
            },
          ],
        })),
      };
    case 'tool-finished':
      return {
        ...state,
        entries: answering(state.entries, (entry) => ({
          ...entry,
          activity: entry.activity.map((one) =>
            one.callId === event.callId
              ? {
                  ...one,
                  outcome: event.outcome,
                  ...(event.reason ? { reason: event.reason } : {}),
                }
              : one,
          ),
        })),
      };
    case 'action':
      return {
        ...state,
        pending: [...state.pending, event.action],
        entries: answering(state.entries, (entry) => ({
          ...entry,
          activity: entry.activity.map((one) =>
            one.outcome === 'running' ? { ...one, outcome: 'pending' } : one,
          ),
        })),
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
