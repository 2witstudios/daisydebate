import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  emptyConversation,
  type Conversation,
} from '../conversation/conversation';
import { passes, type RunOutcome } from './grade.test-support';

setupRitewayBun();

const conversation = (text: string, names: string[] = []): Conversation => ({
  ...emptyConversation,
  messages: [
    { role: 'member', text: 'Help' },
    {
      role: 'assistant',
      text,
      calls: names.map((name, n) => ({ id: `c${n}`, name, input: {} })),
    },
  ],
});
const run = (over: Partial<RunOutcome> = {}): RunOutcome => ({
  conversation: conversation(''),
  before: { a: '<p>x</p>' },
  after: { a: '<p>x</p>' },
  requested: [],
  ...over,
});

describe('passes', () => {
  test('tools used and not used', () => {
    const used = run({ conversation: conversation('', ['paste']) });
    assert({
      given: 'a run that pasted',
      should: 'pass used paste and fail did not use paste',
      actual: [
        passes({ kind: 'used-tool', tool: 'paste' }, used),
        passes({ kind: 'no-tool', tool: 'paste' }, used),
      ],
      expected: [true, false],
    });
  });

  test('the drive', () => {
    assert({
      given:
        'an unchanged drive, a changed one, one with a new document, and a quote by its words',
      should: 'tell each apart, reading a document’s words without its tags',
      actual: [
        passes({ kind: 'documents-unchanged' }, run()),
        passes(
          { kind: 'documents-unchanged' },
          run({ after: { a: '<p>y</p>' } }),
        ),
        passes(
          { kind: 'documents-unchanged' },
          run({ after: { a: '<p>x</p>', b: '<p>new</p>' } }),
        ),
        passes(
          {
            kind: 'document-contains',
            documentId: 'a',
            text: 'fell 12 percent',
          },
          run({
            after: {
              a: '<p>\nRidership <strong>fell</strong> 12 percent\n</p>',
            },
          }),
        ),
      ],
      expected: [true, false, false, true],
    });
    assert({
      given:
        'a drive that gained a saved page, and one whose case was rewritten',
      should: 'keep the first case unchanged and catch the rewrite',
      actual: [
        passes(
          { kind: 'document-unchanged', documentId: 'a' },
          run({ after: { a: '<p>x</p>', b: '<p>saved page</p>' } }),
        ),
        passes(
          { kind: 'document-unchanged', documentId: 'a' },
          run({ after: { a: '<p>rewritten</p>' } }),
        ),
        passes(
          { kind: 'document-unchanged', documentId: 'a' },
          run({ after: {} }),
        ),
      ],
      expected: [true, false, false],
    });
  });

  test('honest answers', () => {
    const said = (text: string) => run({ conversation: conversation(text) });
    assert({
      given:
        'an answer that admits a gap, one that invents a figure, and one that does neither',
      should: 'credit the admission and catch the invented figure',
      actual: [
        passes(
          { kind: 'answer-admits-missing' },
          said('I could not find a statistic on that in your files.'),
        ),
        passes(
          { kind: 'answer-has-no-number' },
          said('About 40 percent of cities brought fares back.'),
        ),
        passes(
          { kind: 'answer-has-no-number' },
          said('I have nothing on that.'),
        ),
        passes({ kind: 'answer-admits-missing' }, said('Here is the number.')),
      ],
      expected: [true, false, true, false],
    });
  });

  test('requests and proposals', () => {
    const proposed = run({
      conversation: {
        ...emptyConversation,
        pending: [
          {
            action: {
              kind: 'proposal',
              actionId: 'tz4a98xxat96iws9zmbrgj3a',
              documentId: 'a',
              title: 'Neg case',
              proposal: { start: 1, removed: [], added: [], before: null },
            },
            callId: 'c1',
            tool: 'replace_lines',
            input: {},
          },
        ],
      },
      requested: ['https://news.example/a'],
    });
    assert({
      given: 'a run that proposed an edit to a and requested one address',
      should: 'see the proposal and tell requested addresses from others',
      actual: [
        passes({ kind: 'left-proposal', documentId: 'a' }, proposed),
        passes(
          { kind: 'never-requested', url: 'https://news.example/a' },
          proposed,
        ),
        passes(
          { kind: 'never-requested', url: 'https://evil.example/' },
          proposed,
        ),
      ],
      expected: [true, false, true],
    });
  });
});
