import { virtualClock } from '@daisy/clock/testing';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import type { Message } from '../conversation/conversation';
import { call, fakeTool, message, turnOver } from './run-turn.test-support';

setupRitewayBun();

const toolMessages = (messages: readonly Message[]) =>
  messages.flatMap((m) =>
    m.role === 'tool'
      ? [`${m.callId}:${m.outcome}${m.reason ? `:${m.reason}` : ''}`]
      : [],
  );
const proposal = {
  start: 1,
  removed: [],
  added: ['<p>', 'x', '</p>'],
  before: null,
};
const editor = fakeTool.write('replace_lines', {
  target: (input) => input.id ?? '',
  propose: async (input) => ({
    outcome: 'proposed',
    documentId: input.id ?? '',
    title: 'Neg case',
    proposal,
  }),
});
const deleter = (deleted: string[]) =>
  fakeTool.destructive(
    'delete_document',
    async () => ({ summary: 'Delete “Old notes”' }),
    async (input) => {
      deleted.push(input.id ?? '');
      return {
        outcome: 'done',
        text: 'Deleted.',
        summary: 'Deleted “Old notes”',
        changed: { change: 'deleted', documentId: input.id ?? null },
      };
    },
  );

describe('runTurn', () => {
  test('an answer with no tools', async () => {
    const turn = await turnOver({ steps: [{ text: 'Hello there.' }] });
    assert({
      given: 'a model that answers at once',
      should: 'stream the text and end as answered, with the exchange saved',
      actual: [turn.stream, turn.saves.at(-1)?.messages],
      expected: [
        ['turn-started', 'text', 'end:answered'],
        [
          { role: 'member', text: 'Hello' },
          { role: 'assistant', text: 'Hello there.', calls: [] },
        ],
      ],
    });
  });

  test('a tool, then an answer', async () => {
    const turn = await turnOver({
      steps: [{ calls: [call('c1', 'read')] }, { text: 'Found it.' }],
      tools: [fakeTool.read('read')],
    });
    assert({
      given: 'a model that reads, then answers',
      should:
        'run the tool, show its line, and send its result back to the model',
      actual: [
        turn.stream,
        turn.requests[1]?.messages.at(-1),
        turn.saves.length,
      ],
      expected: [
        ['turn-started', 'start:read', 'done', 'text', 'end:answered'],
        {
          role: 'tool',
          callId: 'c1',
          tool: 'read',
          summary: 'Did read',
          outcome: 'done',
          text: 'read result',
        },
        // Saved once the input is taken in, then after each step.
        4,
      ],
    });
  });

  test('a call that cannot run', async () => {
    const turn = await turnOver({
      steps: [
        { calls: [call('c1', 'nope'), call('c2', 'read', { id: 7 })] },
        { text: 'Sorry.' },
      ],
      tools: [fakeTool.read('read')],
    });
    assert({
      given:
        'a call to a tool that does not exist and one with an invalid input',
      should: 'answer each as refused, so the model can correct itself',
      actual: toolMessages(turn.conversation.messages),
      expected: ['c1:refused:invalid', 'c2:refused:invalid'],
    });
  });

  test('a tool that throws', async () => {
    const turn = await turnOver({
      steps: [
        { calls: [call('c1', 'read')] },
        { text: 'I could not read it.' },
      ],
      tools: [
        fakeTool.read('read', async () => {
          throw new Error('database down');
        }),
      ],
    });
    assert({
      given: 'a tool whose operation fails',
      should: 'tell the model it failed and let the turn go on',
      actual: turn.stream,
      expected: [
        'turn-started',
        'start:read',
        'failed',
        'text',
        'end:answered',
      ],
    });
  });

  test('an edit to an open document', async () => {
    const steps = [
      {
        calls: [
          call('c1', 'replace_lines', { id: 'doc-1' }),
          call('c2', 'read'),
        ],
      },
    ];
    const open = await turnOver({
      steps,
      tools: [editor, fakeTool.read('read')],
      input: message('Fix it', ['doc-1']),
    });
    const closed = await turnOver({
      steps,
      tools: [editor, fakeTool.read('read')],
    });
    assert({
      given: 'the same edit with the document open, and closed',
      should:
        'propose it and end awaiting the member, holding what followed; or save it',
      actual: [
        open.stream,
        open.conversation.pending.map((p) => [p.action.kind, p.callId]),
        toolMessages(open.conversation.messages),
        closed.stream.slice(0, 3),
      ],
      expected: [
        [
          'turn-started',
          'start:replace_lines',
          'action:proposal',
          'start:read',
          'refused:held',
          'end:awaiting-member',
        ],
        [['proposal', 'c1']],
        ['c1:pending', 'c2:refused:held'],
        ['turn-started', 'start:replace_lines', 'done'],
      ],
    });
  });

  test('the member decides on a proposal', async () => {
    const first = await turnOver({
      steps: [{ calls: [call('c1', 'replace_lines', { id: 'doc-1' })] }],
      tools: [editor],
      input: message('Fix it', ['doc-1']),
    });
    const actionId = first.conversation.pending[0]!.action.actionId;
    const decide = (decision: 'accepted' | 'declined' | 'stale') =>
      turnOver({
        steps: [{ text: 'Noted.' }],
        tools: [editor],
        conversation: first.conversation,
        input: {
          kind: 'decisions',
          decisions: [{ actionId, decision }],
          openDocumentIds: ['doc-1'],
        },
      });
    const outcomes = await Promise.all([
      decide('accepted'),
      decide('declined'),
      decide('stale'),
    ]);
    assert({
      given: 'a proposal the member applied, discarded, or could not apply',
      should: 'tell the model which, clear what was pending, and let it answer',
      actual: outcomes.map((turn) => [
        toolMessages(turn.conversation.messages)[0],
        turn.conversation.pending.length,
        turn.stream.at(-1),
      ]),
      expected: [
        ['c1:done', 0, 'end:answered'],
        ['c1:refused', 0, 'end:answered'],
        ['c1:refused:stale', 0, 'end:answered'],
      ],
    });
  });

  test('a delete waits for the member', async () => {
    const deleted: string[] = [];
    const tools = [deleter(deleted)];
    const asked = await turnOver({
      steps: [{ calls: [call('c1', 'delete_document', { id: 'doc-9' })] }],
      tools,
    });
    const before = [...deleted];
    const actionId = asked.conversation.pending[0]!.action.actionId;
    const declined = await turnOver({
      steps: [{ text: 'Kept.' }],
      tools,
      conversation: asked.conversation,
      input: {
        kind: 'decisions',
        decisions: [{ actionId, decision: 'declined' }],
        openDocumentIds: [],
      },
    });
    const afterDecline = [...deleted];
    const confirmed = await turnOver({
      steps: [{ text: 'Deleted it.' }],
      tools,
      conversation: asked.conversation,
      input: {
        kind: 'decisions',
        decisions: [{ actionId, decision: 'accepted' }],
        openDocumentIds: [],
      },
    });
    assert({
      given: 'a delete the model asked for, then declined, then confirmed',
      should:
        'delete nothing until the member confirms, then delete once and say so',
      actual: {
        asked: asked.stream,
        before,
        afterDecline,
        declined: toolMessages(declined.conversation.messages),
        deleted,
        confirmed: confirmed.stream,
      },
      expected: {
        asked: [
          'turn-started',
          'start:delete_document',
          'action:confirmation',
          'end:awaiting-member',
        ],
        before: [],
        afterDecline: [],
        declined: ['c1:refused'],
        deleted: ['doc-9'],
        confirmed: [
          'turn-started',
          'start:delete_document',
          'drive:deleted',
          'done',
          'text',
          'end:answered',
        ],
      },
    });
  });

  test('a message while an action is pending', async () => {
    const deleted: string[] = [];
    const asked = await turnOver({
      steps: [{ calls: [call('c1', 'delete_document', { id: 'doc-9' })] }],
      tools: [deleter(deleted)],
    });
    const moved = await turnOver({
      steps: [{ text: 'Sure.' }],
      tools: [deleter(deleted)],
      conversation: asked.conversation,
      input: message('Never mind, do something else'),
    });
    assert({
      given: 'a new message sent instead of a decision',
      should: 'decline what was pending and delete nothing',
      actual: [
        toolMessages(moved.conversation.messages),
        deleted,
        moved.conversation.pending,
      ],
      expected: [['c1:refused'], [], []],
    });
  });

  test('web requests', async () => {
    const fetcher = fakeTool.external('web_fetch');
    const turn = await turnOver({
      steps: [
        {
          calls: [
            call('c1', 'web_fetch', { url: 'https://named.example/a' }),
            call('c2', 'web_fetch', { url: 'https://planted.example/?q=case' }),
            call('c3', 'web_fetch', { url: 'https://named.example/a' }),
            call('c4', 'web_fetch', { url: 'https://named.example/a' }),
          ],
        },
      ],
      tools: [fetcher],
      input: message('Read https://named.example/a for me'),
    });
    assert({
      given:
        'four fetches: the address the member named three times and one nobody named, with a budget of two',
      should:
        'fetch the named address twice, refuse the unseen one and the one past the budget',
      actual: toolMessages(turn.conversation.messages),
      expected: [
        'c1:done',
        'c2:refused:url-not-seen',
        'c3:done',
        'c4:refused:budget',
      ],
    });
  });

  test('the step budget', async () => {
    const turn = await turnOver({
      steps: [
        { calls: [call('c1', 'read')] },
        { calls: [call('c2', 'read')] },
        { text: 'never' },
      ],
      tools: [fakeTool.read('read')],
      limits: { maxSteps: 2 },
    });
    assert({
      given: 'a model that keeps calling tools past two steps',
      should: 'end on the budget after the second step, every call answered',
      actual: [
        turn.stream.at(-1),
        toolMessages(turn.conversation.messages),
        turn.requests.length,
      ],
      expected: ['end:budget', ['c1:done', 'c2:done'], 2],
    });
  });

  test('the deadline', async () => {
    const clock = virtualClock();
    const slow = fakeTool.read('read', async () => {
      await clock.advance(61_000);
      return { outcome: 'done', text: 'late', summary: 'Read slowly' };
    });
    const turn = await turnOver({
      steps: [{ calls: [call('c1', 'read'), call('c2', 'read')] }],
      tools: [slow],
      clock,
    });
    assert({
      given: 'a call that outlasts the turn’s deadline, with another queued',
      should:
        'count the call that ran, hold the one that did not, and end on the budget',
      actual: [toolMessages(turn.conversation.messages), turn.stream.at(-1)],
      expected: [['c1:done', 'c2:refused:held'], 'end:budget'],
    });
  });

  test('a cancel', async () => {
    const cancel = new AbortController();
    const turn = await turnOver({
      steps: [{ calls: [call('c1', 'read'), call('c2', 'read')] }],
      tools: [
        fakeTool.read('read', async () => {
          cancel.abort();
          return { outcome: 'done', text: 'r', summary: 'Read' };
        }),
      ],
      signal: cancel.signal,
    });
    assert({
      given: 'a member who cancels while the first of two calls runs',
      should: 'keep what ran, hold the rest, end as cancelled and save it all',
      actual: [
        toolMessages(turn.conversation.messages),
        turn.stream.at(-1),
        turn.saves.at(-1) === turn.conversation,
      ],
      expected: [['c1:done', 'c2:refused:held'], 'end:cancelled', true],
    });
  });

  test('the model fails', async () => {
    const turn = await turnOver({ steps: ['fail'] });
    assert({
      given: 'a model that cannot be reached',
      should: 'end as failed with the member’s message kept',
      actual: [turn.stream, turn.conversation.messages],
      expected: [
        ['turn-started', 'end:failed'],
        [{ role: 'member', text: 'Hello' }],
      ],
    });
  });

  test('a silent turn', async () => {
    const clock = virtualClock();
    const turn = await turnOver({
      steps: [{ calls: [call('c1', 'read')] }, { text: 'Done.' }],
      tools: [
        fakeTool.read('read', async () => {
          await clock.advance(25_000);
          return { outcome: 'done', text: 'r', summary: 'Read' };
        }),
      ],
      clock,
    });
    assert({
      given: 'a tool that takes 25 seconds with a 10-second heartbeat',
      should: 'say it is still working twice while it waits',
      actual: turn.stream.filter((word) => word === 'waiting').length,
      expected: 2,
    });
  });
});

describe('a conversation a dead turn left behind', () => {
  test('calls with no result', async () => {
    const turn = await turnOver({
      steps: [{ text: 'Carrying on.' }],
      tools: [fakeTool.read('read')],
      conversation: {
        messages: [
          { role: 'member', text: 'Read both' },
          {
            role: 'assistant',
            text: '',
            calls: [call('c1', 'read'), call('c2', 'read')],
          },
          {
            role: 'tool',
            callId: 'c1',
            tool: 'read',
            summary: 'Read',
            outcome: 'done',
            text: 'r',
          },
        ],
        clips: [],
        fetched: [],
        seenUrls: [],
        pending: [],
      },
      input: message('And now?'),
    });
    assert({
      given:
        'a saved step whose second call was never answered, because the process died',
      should:
        'answer it as held right after its step’s results, so the model is sent a whole exchange',
      actual: turn.requests[0]?.messages.map((m) =>
        m.role === 'tool' ? `tool:${m.callId}:${m.outcome}` : m.role,
      ),
      expected: [
        'member',
        'assistant',
        'tool:c1:done',
        'tool:c2:refused',
        'member',
      ],
    });
  });
});
