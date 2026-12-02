import '../../lib/zod-jitless';
import {
  assistantConversationSchema,
  type AssistantDecision,
  type AssistantPlace,
  type AssistantTurnInput,
} from '@daisy/protocol/assistant-turn';
import {
  decisionsReady,
  initialPanelState,
  reducePanel,
  type PanelEvent,
  type PanelState,
} from '../../features/assistant/panel/panel-state';
import type { DocumentDesk } from '../documents/document-desk';
import type { BrowserTransport } from '../edge/browser-request';
import { turnEvents } from './read-turn-stream';

const TURNS = '/api/assistant/turns';
const conversationUrl = (place: AssistantPlace) =>
  place.kind === 'prep'
    ? '/api/assistant/conversation'
    : `/api/assistant/conversation?round=${place.roundId}`;

/**
 * Holds one place's conversation with the Assistant and does what the member
 * asks of it: reads it back, sends a message or their decisions and folds
 * the turn's stream into the panel's state, and stops or forgets it. The
 * document desk is where it meets the member's open documents; `desk` is read
 * when needed, since a manager may not have started when the panel does.
 */
export function createAssistantDriver({
  place,
  transport,
  desk,
  seed = initialPanelState,
}: {
  readonly place: AssistantPlace;
  readonly transport: BrowserTransport;
  readonly desk: () => DocumentDesk | null;
  readonly seed?: PanelState;
}) {
  const listeners = new Set<() => void>();
  let state = seed;
  let stopped = false;
  let running: AbortController | null = null;
  /** What runs once a turn ends; set below, once decisions can be sent. */
  let afterTurn: () => Promise<void> = async () => undefined;

  const dispatch = (event: PanelEvent) => {
    if (stopped) return;
    const next = reducePanel(state, event);
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };

  const load = async () => {
    try {
      const response = await transport(conversationUrl(place), {
        cache: 'no-store',
      });
      const view = response.ok
        ? assistantConversationSchema.safeParse(await response.json())
        : null;
      dispatch(
        view?.success
          ? { type: 'conversation-read', view: view.data }
          : { type: 'conversation-unavailable' },
      );
    } catch {
      dispatch({ type: 'conversation-unavailable' });
    }
  };

  /** Runs one turn: posts its input and folds the stream until it ends. */
  const turn = async (
    input: Exclude<AssistantTurnInput, { readonly kind: 'reset' }>,
  ) => {
    const abort = new AbortController();
    running = abort;
    let ended = false;
    try {
      const response = await transport(TURNS, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, place, input }),
        signal: abort.signal,
      });
      if (!response.ok || !response.body) {
        dispatch({ type: 'turn-refused', status: response.status });
        return;
      }
      for await (const event of turnEvents(response.body)) {
        if (event.type === 'drive-changed') desk()?.driveChanged();
        if (event.type === 'turn-ended') ended = true;
        dispatch({ type: 'turn-event', event });
      }
    } catch {
      // A member's own Stop reads as cancelled; anything else as a failure.
      if (abort.signal.aborted) {
        ended = true;
        dispatch({
          type: 'turn-event',
          event: { v: 1, type: 'turn-ended', reason: 'cancelled' },
        });
      }
    } finally {
      if (running === abort) running = null;
      if (!ended) dispatch({ type: 'stream-broke' });
    }
    // Decisions made while this turn was closing go now that it has ended.
    if (!stopped) await afterTurn();
  };

  /** What is typed is saved first, so the Assistant reads the text on screen. */
  const settled = async () => {
    try {
      await desk()?.settle();
    } catch {
      // A save that fails is the manager's to report; the turn still runs.
    }
    return [...(desk()?.openIds() ?? [])];
  };

  /**
   * Sends the member's decisions once every pending action has one and no
   * turn runs. A decision made while the turn that asked is still closing
   * waits for that turn to end, then goes.
   */
  const sendDecisions = async (): Promise<void> => {
    const decisions = decisionsReady(state);
    if (!decisions) return;
    dispatch({ type: 'decisions-sent' });
    await turn({
      kind: 'decisions',
      decisions: [...decisions],
      openDocumentIds: await settled(),
    });
  };
  afterTurn = sendDecisions;

  void load();

  return {
    readSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      stopped = true;
      running?.abort();
      listeners.clear();
    },
    /** Sends a message; ignored while a turn runs or when it is blank. */
    async send(text: string) {
      const message = text.trim();
      if (message === '' || state.turn === 'running') return;
      dispatch({ type: 'message-sent', text: message });
      await turn({
        kind: 'message',
        text: message,
        openDocumentIds: await settled(),
      });
    },
    /**
     * Records the member's decision on a pending action. Accepting a proposal
     * applies it to the open document here; one that no longer fits is sent
     * as stale. Once every pending action is decided they are sent together.
     */
    async decide(
      actionId: string,
      decision: Exclude<AssistantDecision, 'stale'>,
    ) {
      const action = state.pending.find((one) => one.actionId === actionId);
      if (!action || state.decisions[actionId] !== undefined) return;
      const applied =
        action.kind === 'proposal' && decision === 'accepted'
          ? (desk()?.apply(action.documentId, action.proposal) ?? false)
          : true;
      dispatch({
        type: 'decided',
        actionId,
        decision: applied ? decision : 'stale',
      });
      await sendDecisions();
    },
    /** Stops the turn that is running. */
    stop() {
      running?.abort();
    },
    /** Forgets the conversation, here and on the server. */
    async reset() {
      running?.abort();
      dispatch({ type: 'reset' });
      try {
        await transport(TURNS, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ v: 1, place, input: { kind: 'reset' } }),
        });
      } catch {
        // The server's copy expires on its own.
      }
    },
  };
}
