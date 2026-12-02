import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import type { AssistantTurnEvent } from '@daisy/protocol/assistant-turn';
import {
  decisionsReady,
  initialPanelState,
  reducePanel,
  type PanelEvent,
  type PanelState,
} from './panel-state';

setupRitewayBun();

const id = (n: number) => `act${String(n).padStart(21, '0')}`;
const ready: PanelState = { ...initialPanelState, standing: 'ready' };
const fold = (events: readonly PanelEvent[], from: PanelState = ready) =>
  events.reduce(reducePanel, from);
const turn = (event: Record<string, unknown>): PanelEvent => ({
  type: 'turn-event',
  event: { v: 1, ...event } as AssistantTurnEvent,
});
const confirmation = {
  kind: 'confirmation' as const,
  actionId: id(1),
  summary: 'Delete “Old” for good',
};
const proposal = {
  kind: 'proposal' as const,
  actionId: id(2),
  documentId: id(9),
  title: 'Neg case',
  proposal: {
    start: 1,
    removed: [],
    added: ['<p>', 'x', '</p>'],
    before: null,
  },
};

describe('reducePanel', () => {
  test('a turn that reads, then answers', () => {
    const state = fold([
      { type: 'message-sent', text: 'Find it' },
      turn({ type: 'turn-started' }),
      turn({ type: 'text', text: 'Looking' }),
      turn({ type: 'text', text: ' now.' }),
      turn({
        type: 'tool-started',
        callId: 'c1',
        tool: 'read',
        summary: 'Reading',
      }),
      turn({ type: 'waiting' }),
      turn({
        type: 'tool-finished',
        callId: 'c1',
        summary: 'Read “Neg case”',
        outcome: 'done',
      }),
      turn({ type: 'text', text: 'Found it.' }),
      turn({ type: 'turn-ended', reason: 'answered' }),
    ]);
    assert({
      given: 'a message, streamed words, a tool and more words',
      should:
        'show one answer as its parts in order: the words, the tool with its finished line, then the later words',
      actual: [state.entries, state.turn, state.notice],
      expected: [
        [
          { from: 'member', text: 'Find it' },
          {
            from: 'assistant',
            parts: [
              { kind: 'text', text: 'Looking now.' },
              {
                kind: 'tool',
                callId: 'c1',
                tool: 'read',
                summary: 'Read “Neg case”',
                outcome: 'done',
              },
              { kind: 'text', text: 'Found it.' },
            ],
          },
        ],
        'idle',
        null,
      ],
    });
  });

  test('a refused tool', () => {
    const state = fold([
      { type: 'message-sent', text: 'Fix it' },
      turn({
        type: 'tool-started',
        callId: 'c1',
        tool: 'replace_lines',
        summary: 'Editing',
      }),
      turn({
        type: 'tool-finished',
        callId: 'c1',
        summary: 'Editing',
        outcome: 'refused',
        reason: 'stale',
      }),
    ]);
    assert({
      given: 'a tool that was refused as stale',
      should: 'show it refused with its reason, and keep the turn running',
      actual: [state.entries.at(-1), state.turn],
      expected: [
        {
          from: 'assistant',
          parts: [
            {
              kind: 'tool',
              callId: 'c1',
              tool: 'replace_lines',
              summary: 'Editing',
              outcome: 'refused',
              reason: 'stale',
            },
          ],
        },
        'running',
      ],
    });
  });

  test('actions for the member', () => {
    const waiting = fold([
      { type: 'message-sent', text: 'Tidy up' },
      turn({
        type: 'tool-started',
        callId: 'c1',
        tool: 'replace_lines',
        summary: 'Editing',
      }),
      turn({ type: 'action', action: proposal }),
      turn({
        type: 'tool-started',
        callId: 'c2',
        tool: 'delete_document',
        summary: 'Asking',
      }),
      turn({ type: 'action', action: confirmation }),
      turn({ type: 'turn-ended', reason: 'awaiting-member' }),
    ]);
    const one = reducePanel(waiting, {
      type: 'decided',
      actionId: id(2),
      decision: 'accepted',
    });
    const both = reducePanel(one, {
      type: 'decided',
      actionId: id(1),
      decision: 'declined',
    });
    const sent = reducePanel(both, { type: 'decisions-sent' });
    assert({
      given:
        'a turn that left a proposal and a confirmation, decided one at a time',
      should:
        'hold both, send nothing until each is decided, then send both and run again',
      actual: {
        pending: waiting.pending.map((action) => action.kind),
        shown:
          waiting.entries.at(-1)?.from === 'assistant'
            ? waiting.entries.at(-1)
            : null,
        afterOne: decisionsReady(one),
        afterBoth: decisionsReady(both),
        sent: [sent.pending, sent.turn],
      },
      expected: {
        pending: ['proposal', 'confirmation'],
        shown: {
          from: 'assistant',
          parts: [
            {
              kind: 'tool',
              callId: 'c1',
              tool: 'replace_lines',
              summary: 'Editing',
              outcome: 'pending',
            },
            {
              kind: 'tool',
              callId: 'c2',
              tool: 'delete_document',
              summary: 'Asking',
              outcome: 'pending',
            },
          ],
        },
        afterOne: null,
        afterBoth: [
          { actionId: id(2), decision: 'accepted' },
          { actionId: id(1), decision: 'declined' },
        ],
        sent: [[], 'running'],
      },
    });
  });

  test('a message while actions wait', () => {
    const state = fold([
      { type: 'message-sent', text: 'Delete it' },
      turn({ type: 'action', action: confirmation }),
      turn({ type: 'turn-ended', reason: 'awaiting-member' }),
      { type: 'message-sent', text: 'Never mind' },
    ]);
    assert({
      given: 'a new message sent instead of a decision',
      should: 'clear what was pending, as the server declines it',
      actual: [state.pending, state.turn],
      expected: [[], 'running'],
    });
  });

  test('how a turn can end badly', () => {
    const running = fold([
      { type: 'message-sent', text: 'Go' },
      turn({
        type: 'tool-started',
        callId: 'c1',
        tool: 'read',
        summary: 'Reading',
      }),
    ]);
    const ends = (event: PanelEvent) => {
      const state = reducePanel(running, event);
      const last = state.entries.at(-1);
      return [
        state.turn,
        state.notice,
        last?.from === 'assistant' && last.parts[0]?.kind === 'tool'
          ? last.parts[0].outcome
          : null,
      ];
    };
    assert({
      given:
        'a running tool when the stream breaks, the turn fails, the budget ends or the member stops it',
      should:
        'go idle with a notice, and never leave the tool looking as if it still ran',
      actual: [
        ends({ type: 'stream-broke' }),
        ends(turn({ type: 'turn-ended', reason: 'failed' })),
        ends(turn({ type: 'turn-ended', reason: 'budget' })),
        ends(turn({ type: 'turn-ended', reason: 'cancelled' })),
      ],
      expected: [
        ['idle', 'failed', 'failed'],
        ['idle', 'failed', 'failed'],
        ['idle', 'budget', 'failed'],
        ['idle', 'cancelled', 'failed'],
      ],
    });
  });

  test('a request refused before it began', () => {
    const notice = (status: number) =>
      fold([
        { type: 'message-sent', text: 'Hi' },
        { type: 'turn-refused', status },
      ]).notice;
    assert({
      given:
        'a turn already running, the daily limit, the Assistant switched off and a server fault',
      should: 'say which',
      actual: [notice(409), notice(429), notice(404), notice(500)],
      expected: ['busy', 'limit', 'unavailable', 'failed'],
    });
  });

  test('the conversation read back', () => {
    const view = {
      v: 1 as const,
      entries: [{ from: 'member' as const, text: 'Earlier' }],
      pending: [confirmation],
    };
    const loaded = reducePanel(initialPanelState, {
      type: 'conversation-read',
      view,
    });
    const running = fold([{ type: 'message-sent', text: 'Now' }], loaded);
    assert({
      given: 'a read while idle, and the same read landing while a turn runs',
      should:
        'show the first, and ignore the second so it does not erase the stream',
      actual: [
        [loaded.standing, loaded.entries.length, loaded.pending.length],
        reducePanel(running, { type: 'conversation-read', view }) === running,
        reducePanel(initialPanelState, { type: 'conversation-unavailable' })
          .standing,
      ],
      expected: [['ready', 1, 1], true, 'unavailable'],
    });
  });

  test('a reset', () => {
    assert({
      given: 'a conversation, then a reset',
      should: 'show an empty, ready panel',
      actual: fold([{ type: 'message-sent', text: 'Hi' }, { type: 'reset' }]),
      expected: ready,
    });
  });
});
