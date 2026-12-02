import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import type { AssistantTurnEvent } from '@daisy/protocol/assistant-turn';
import type { DocumentDesk } from '../documents/document-desk';
import type { BrowserTransport } from '../edge/browser-request';
import { createAssistantDriver } from './assistant-driver';

setupRitewayBun();

const id = (n: number) => `act${String(n).padStart(21, '0')}`;
const line = (event: Record<string, unknown>) =>
  `${JSON.stringify({ v: 1, ...event } as AssistantTurnEvent)}\n`;
const proposal = {
  kind: 'proposal',
  actionId: id(1),
  documentId: id(9),
  title: 'Neg case',
  proposal: {
    start: 1,
    removed: [],
    added: ['<p>', 'x', '</p>'],
    before: null,
  },
};
const empty = { v: 1, entries: [], pending: [] };

/** A transport that answers conversation reads and plays one stream per turn. */
const world = (
  turns: readonly (readonly string[] | number)[],
  options: { readonly applies?: boolean; readonly conversation?: unknown } = {},
) => {
  const sent: unknown[] = [];
  const desked: string[] = [];
  let played = 0;
  const transport = (async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/assistant/conversation'))
      return Response.json(options.conversation ?? empty);
    const body = JSON.parse(init?.body as string) as { input: unknown };
    sent.push(body.input);
    const turn = turns[played++] ?? [];
    if (typeof turn === 'number') return new Response(null, { status: turn });
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          // Split mid-line, as a network does.
          const text = turn.join('');
          const cut = Math.floor(text.length / 2);
          for (const part of [text.slice(0, cut), text.slice(cut)])
            controller.enqueue(new TextEncoder().encode(part));
          controller.close();
        },
      }),
    );
  }) as BrowserTransport;
  const desk: DocumentDesk = {
    openIds: () => [id(9)],
    settle: async () => void desked.push('settle'),
    apply: (documentId) => {
      desked.push(`apply:${documentId}`);
      return options.applies ?? true;
    },
    driveChanged: () => void desked.push('drive'),
  };
  const driver = createAssistantDriver({
    place: { kind: 'prep' },
    transport,
    desk: () => desk,
  });
  return { driver, sent, desked };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the assistant driver', () => {
  test('a message and its stream', async () => {
    const { driver, sent, desked } = world([
      [
        line({ type: 'turn-started' }),
        line({
          type: 'tool-started',
          callId: 'c1',
          tool: 'create_document',
          summary: 'Creating “Neg”',
        }),
        line({ type: 'drive-changed', change: 'created', documentId: id(3) }),
        line({
          type: 'tool-finished',
          callId: 'c1',
          summary: 'Created “Neg”',
          outcome: 'done',
        }),
        '{"v":1,"type":"from-a-newer-server"}\n',
        line({ type: 'text', text: 'Created it.' }),
        line({ type: 'turn-ended', reason: 'answered' }),
      ],
    ]);
    await settle();
    await driver.send('  Draft a neg case  ');
    const state = driver.readSnapshot();
    assert({
      given:
        'a message whose turn creates a document, with a line this build does not know',
      should:
        'save what is typed first, name the open documents, fold the stream and tell the desk the drive changed',
      actual: {
        sent,
        desked,
        entries: state.entries,
        turn: state.turn,
      },
      expected: {
        sent: [
          {
            kind: 'message',
            text: 'Draft a neg case',
            openDocumentIds: [id(9)],
          },
        ],
        desked: ['settle', 'drive'],
        entries: [
          { from: 'member', text: 'Draft a neg case' },
          {
            from: 'assistant',
            parts: [
              {
                kind: 'tool',
                callId: 'c1',
                tool: 'create_document',
                summary: 'Created “Neg”',
                outcome: 'done',
              },
              { kind: 'text', text: 'Created it.' },
            ],
          },
        ],
        turn: 'idle',
      },
    });
  });

  const proposing = [
    line({
      type: 'tool-started',
      callId: 'c1',
      tool: 'replace_lines',
      summary: 'Editing',
    }),
    line({ type: 'action', action: proposal }),
    line({ type: 'turn-ended', reason: 'awaiting-member' }),
  ];
  const answered = [
    line({ type: 'text', text: 'Done.' }),
    line({ type: 'turn-ended', reason: 'answered' }),
  ];

  test('a proposal the member applies', async () => {
    const { driver, sent, desked } = world([proposing, answered]);
    await settle();
    await driver.send('Fix the intro');
    await driver.decide(id(1), 'accepted');
    assert({
      given: 'a proposal the member accepts',
      should:
        'apply it to the open document, then tell the Assistant it was applied',
      actual: [
        desked.includes(`apply:${id(9)}`),
        sent[1],
        driver.readSnapshot().pending,
      ],
      expected: [
        true,
        {
          kind: 'decisions',
          decisions: [{ actionId: id(1), decision: 'accepted' }],
          openDocumentIds: [id(9)],
        },
        [],
      ],
    });
  });

  test('a proposal that no longer fits, and one discarded', async () => {
    const stale = world([proposing, answered], { applies: false });
    await settle();
    await stale.driver.send('Fix the intro');
    await stale.driver.decide(id(1), 'accepted');
    const discarded = world([proposing, answered]);
    await settle();
    await discarded.driver.send('Fix the intro');
    await discarded.driver.decide(id(1), 'declined');
    const decision = (sent: unknown[]) =>
      (sent[1] as { decisions: { decision: string }[] }).decisions[0]?.decision;
    assert({
      given: 'an accepted proposal the document refuses, and a discarded one',
      should:
        'report the first as stale, and the second as declined without touching the document',
      actual: [
        decision(stale.sent),
        decision(discarded.sent),
        discarded.desked.some((word) => word.startsWith('apply')),
      ],
      expected: ['stale', 'declined', false],
    });
  });

  test('a turn that cannot start or breaks off', async () => {
    const busy = world([409]);
    await settle();
    await busy.driver.send('Hi');
    const cut = world([[line({ type: 'text', text: 'Half an ans' })]]);
    await settle();
    await cut.driver.send('Hi');
    assert({
      given:
        'a turn refused because one is running, and a stream that ends with no ending',
      should: 'go idle with a notice each time',
      actual: [
        [busy.driver.readSnapshot().turn, busy.driver.readSnapshot().notice],
        [cut.driver.readSnapshot().turn, cut.driver.readSnapshot().notice],
      ],
      expected: [
        ['idle', 'busy'],
        ['idle', 'failed'],
      ],
    });
  });

  test('the conversation as it was, and a reset', async () => {
    const { driver, sent } = world([], {
      conversation: {
        v: 1,
        entries: [{ from: 'member', text: 'Earlier' }],
        pending: [],
      },
    });
    await settle();
    const read = driver.readSnapshot();
    await driver.reset();
    assert({
      given: 'a panel opened on an earlier conversation, then reset',
      should: 'show the conversation, then forget it here and on the server',
      actual: [
        [read.standing, read.entries],
        driver.readSnapshot().entries,
        sent,
      ],
      expected: [
        ['ready', [{ from: 'member', text: 'Earlier' }]],
        [],
        [{ kind: 'reset' }],
      ],
    });
  });
});

describe('a decision made while the turn is closing', () => {
  test('waits for the turn to end, then goes', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent: unknown[] = [];
    let turns = 0;
    const transport = (async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/assistant/conversation'))
        return Response.json(empty);
      sent.push((JSON.parse(init?.body as string) as { input: unknown }).input);
      turns += 1;
      if (turns > 1)
        return new Response(line({ type: 'turn-ended', reason: 'answered' }));
      // The action arrives, then the stream stays open until released.
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                line({ type: 'action', action: proposal }),
              ),
            );
            await held;
            controller.enqueue(
              new TextEncoder().encode(
                line({ type: 'turn-ended', reason: 'awaiting-member' }),
              ),
            );
            controller.close();
          },
        }),
      );
    }) as BrowserTransport;
    const driver = createAssistantDriver({
      place: { kind: 'prep' },
      transport,
      desk: () => ({
        openIds: () => [],
        settle: async () => undefined,
        apply: () => true,
        driveChanged: () => undefined,
      }),
    });
    await settle();
    const asking = driver.send('Fix the intro');
    await settle();
    await driver.decide(id(1), 'accepted');
    const beforeEnd = sent.length;
    release();
    await asking;
    assert({
      given:
        'Apply clicked after the proposal arrives but before the turn ends',
      should: 'hold the decision until the turn ends, then send it',
      actual: [beforeEnd, sent[1]],
      expected: [
        1,
        {
          kind: 'decisions',
          decisions: [{ actionId: id(1), decision: 'accepted' }],
          openDocumentIds: [],
        },
      ],
    });
  });
});
