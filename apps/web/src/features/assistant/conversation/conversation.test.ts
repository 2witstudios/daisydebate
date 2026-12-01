import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { compact, stubOf } from './compaction';
import {
  conversationLimits,
  emptyConversation,
  remember,
  urlsIn,
  type Clip,
  type Conversation,
  type Message,
} from './conversation';
import { conversationView } from './conversation-view';

setupRitewayBun();

const clip = (id: string): Clip => ({
  id,
  lines: ['<p>', 'x', '</p>'],
  from: { ref: 'document:d', title: 'Notes', source: null },
});
const result = (
  callId: string,
  text: string,
  summary = `Read ${callId}`,
): Message => ({
  role: 'tool',
  callId,
  tool: 'read',
  summary,
  outcome: 'done',
  text,
});

describe('remember', () => {
  test('the clipboard keeps its newest clips', () => {
    const full = Array.from({ length: conversationLimits.clips + 2 }, (_, n) =>
      clip(`c${n}`),
    ).reduce<Conversation>(
      (c, one) => remember(c, { clip: one }),
      emptyConversation,
    );
    assert({
      given: 'two more clips than the clipboard holds',
      should: 'drop the two oldest',
      actual: [full.clips.length, full.clips[0]?.id, full.clips.at(-1)?.id],
      expected: [
        conversationLimits.clips,
        'c2',
        `c${conversationLimits.clips + 1}`,
      ],
    });
  });

  test('addresses are remembered once', () => {
    const seen = remember(
      remember(emptyConversation, { urls: ['https://a.example/1'] }),
      { urls: ['https://a.example/1', 'https://b.example/2'] },
    ).seenUrls;
    assert({
      given: 'an address seen twice and another once',
      should: 'hold each once',
      actual: seen,
      expected: ['https://a.example/1', 'https://b.example/2'],
    });
  });

  test('a saved page is no longer held as fetched', () => {
    const page = {
      id: 'f1',
      title: 'Report',
      html: '<p>x</p>',
      source: {
        url: 'https://a.example/1',
        site: 'a.example',
        author: null,
        publishedOn: null,
        capturedAt: '2026-10-05T18:00:00.000Z',
      },
    };
    const held = remember(emptyConversation, { fetched: page });
    assert({
      given: 'a fetched page, then word that it was saved',
      should: 'hold it, then let it go',
      actual: [
        held.fetched.length,
        remember(held, { forgetFetched: 'f1' }).fetched.length,
      ],
      expected: [1, 0],
    });
  });
});

describe('urlsIn', () => {
  test('addresses a member wrote', () => {
    assert({
      given:
        'a message naming two HTTPS addresses, one ending a sentence, and a plain-HTTP one',
      should: 'find the two, without the sentence’s full stop',
      actual: urlsIn(
        'Read https://a.example/report?x=1 and (https://b.example/p). Not http://c.example.',
      ),
      expected: ['https://a.example/report?x=1', 'https://b.example/p'],
    });
  });
});

describe('compact', () => {
  const long = 'x'.repeat(1_000);
  const conversation: Conversation = {
    ...emptyConversation,
    messages: [
      { role: 'member', text: 'Find it' },
      {
        role: 'assistant',
        text: '',
        calls: [{ id: 'c1', name: 'read', input: {} }],
      },
      result('c1', long),
      {
        role: 'assistant',
        text: '',
        calls: [{ id: 'c2', name: 'read', input: {} }],
      },
      result('c2', long),
      { role: 'assistant', text: 'Done.', calls: [] },
    ],
  };

  test('within its budget', () => {
    assert({
      given: 'a conversation smaller than its budget',
      should: 'be returned untouched',
      actual: compact(conversation, 10_000) === conversation,
      expected: true,
    });
  });

  test('past its budget', () => {
    const compacted = compact(conversation, 1_500, 2);
    assert({
      given: 'two long results and room for one',
      should: 'stub the older result, keep the newer one and every word said',
      actual: compacted.messages.map((m) =>
        m.role === 'tool' ? (m.text === long ? 'whole' : m.text) : m.text,
      ),
      expected: ['Find it', '', stubOf('Read c1'), '', 'whole', 'Done.'],
    });
  });

  test('the step in progress', () => {
    assert({
      given: 'a budget nothing fits, with the last four messages protected',
      should: 'never stub a protected result',
      actual: compact(conversation, 10, 4).messages.at(-2),
      expected: result('c2', long),
    });
  });
});

describe('conversationView', () => {
  test('what the panel shows after a reload', () => {
    const view = conversationView({
      ...emptyConversation,
      messages: [
        { role: 'member', text: 'Find it' },
        {
          role: 'assistant',
          text: 'Looking.',
          calls: [{ id: 'c1', name: 'read', input: {} }],
        },
        result('c1', 'SECRET CONTENT', 'Read “Neg case”'),
        { role: 'assistant', text: 'Found it.', calls: [] },
      ],
    });
    assert({
      given: 'a turn of two steps with one tool call',
      should:
        'show one answer as its parts in order, with the tool’s line and never its content',
      actual: view,
      expected: {
        v: 1,
        entries: [
          { from: 'member', text: 'Find it' },
          {
            from: 'assistant',
            parts: [
              { kind: 'text', text: 'Looking.' },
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
        pending: [],
      },
    });
  });
});
