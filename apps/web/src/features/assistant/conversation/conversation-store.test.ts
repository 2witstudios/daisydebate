import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { emptyConversation, type Conversation } from './conversation';
import {
  parseConversation,
  redisConversationStore,
  serializeConversation,
} from './conversation-store';

setupRitewayBun();

const id = 'tz4a98xxat96iws9zmbrgj3a';
const source = {
  url: 'https://news.example/a',
  site: 'news.example',
  author: null,
  publishedOn: null,
  capturedAt: '2026-10-05T18:00:00.000Z',
};
const full: Conversation = {
  messages: [
    { role: 'member', text: 'Fix it' },
    {
      role: 'assistant',
      text: '',
      calls: [{ id: 'c1', name: 'read', input: { start: 1 } }],
    },
    {
      role: 'tool',
      callId: 'c1',
      tool: 'read',
      summary: 'Read',
      outcome: 'refused',
      reason: 'stale',
      text: 'x'.repeat(2_000),
    },
  ],
  clips: [
    {
      id,
      lines: ['<p>', 'x', '</p>'],
      from: { ref: `document:${id}`, title: 'Page', source },
    },
  ],
  fetched: [{ id, title: 'Page', html: '<p>x</p>', source }],
  seenUrls: ['https://news.example/a'],
  pending: [
    {
      action: { kind: 'confirmation', actionId: id, summary: 'Delete “Old”' },
      callId: 'c2',
      tool: 'delete_document',
      input: { documentId: id },
    },
  ],
};

describe('a stored conversation', () => {
  test('round trip', () => {
    assert({
      given: 'a conversation with every kind of content',
      should: 'read back exactly as it was written',
      actual: parseConversation(serializeConversation(full)),
      expected: full,
    });
  });

  test('what cannot be read', () => {
    assert({
      given:
        'nothing stored, text that is not JSON, another version and an unknown field',
      should: 'read each as an empty conversation',
      actual: [
        parseConversation(null),
        parseConversation('{not json'),
        parseConversation(JSON.stringify({ ...full, v: 2 })),
        parseConversation(JSON.stringify({ v: 1, ...full, extra: true })),
      ],
      expected: [
        emptyConversation,
        emptyConversation,
        emptyConversation,
        emptyConversation,
      ],
    });
  });
});

describe('redisConversationStore', () => {
  const memory = (cap: number) => {
    const held = new Map<string, string>();
    const keyOf = (key: { actorId: string; place: string }) =>
      `${key.actorId}/${key.place}`;
    const store = redisConversationStore(
      {
        loadAssistantConversation: async (key) => held.get(keyOf(key)) ?? null,
        saveAssistantConversation: async (input) => {
          if (input.body.length > cap) return false;
          held.set(keyOf(input), input.body);
          return true;
        },
        clearAssistantConversation: async (key) => void held.delete(keyOf(key)),
        claimAssistantTurn: async () => true,
        releaseAssistantTurn: async () => undefined,
      },
      60,
    );
    return { store, held };
  };
  const prep = { actorId: 'actor1', place: { kind: 'prep' } as const };
  const round = {
    actorId: 'actor1',
    place: { kind: 'round', roundId: id } as const,
  };

  test('one conversation per place', async () => {
    const { store, held } = memory(1_000_000);
    await store.save(prep, full);
    assert({
      given: 'a conversation saved in Prep',
      should: 'be read back in Prep and be absent in a Round',
      actual: [
        await store.load(prep),
        await store.load(round),
        [...held.keys()],
      ],
      expected: [full, emptyConversation, ['actor1/prep']],
    });
  });

  test('a conversation too large to store', async () => {
    const big: Conversation = {
      ...full,
      messages: [
        ...Array.from({ length: 40 }, (_, n) => ({
          role: 'tool' as const,
          callId: `c${n}`,
          tool: 'read',
          summary: `Read ${n}`,
          outcome: 'done' as const,
          text: 'x'.repeat(20_000),
        })),
        { role: 'member', text: 'And now?' },
      ],
    };
    const { store } = memory(300_000);
    await store.save(prep, big);
    const kept = await store.load(prep);
    assert({
      given: 'a conversation of long tool results past what the store holds',
      should:
        'keep every message and what the member said, giving up old results’ content',
      actual: [
        kept.messages.length,
        kept.messages.at(-1),
        kept.messages[0]?.role === 'tool' &&
          kept.messages[0].text.startsWith('[Earlier result removed'),
      ],
      expected: [41, { role: 'member', text: 'And now?' }, true],
    });
  });
});
