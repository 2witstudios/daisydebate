import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  assistantConversationSchema,
  assistantTurnEventSchema,
  assistantTurnRequestSchema,
} from './assistant-turn';

setupRitewayBun();

const id = 'tz4a98xxat96iws9zmbrgj3a';
const request = (input: unknown, place: unknown = { kind: 'prep' }) =>
  assistantTurnRequestSchema.safeParse({ v: 1, place, input }).success;
const event = (value: Record<string, unknown>) =>
  assistantTurnEventSchema.safeParse({ v: 1, ...value }).success;

describe('assistantTurnRequestSchema', () => {
  test('the three ways a turn starts', () => {
    assert({
      given:
        'a message, a set of decisions and a reset, in Prep and in a Round',
      should: 'accept each',
      actual: [
        request({ kind: 'message', text: 'Find it', openDocumentIds: [id] }),
        request(
          {
            kind: 'decisions',
            decisions: [{ actionId: id, decision: 'stale' }],
            openDocumentIds: [],
          },
          { kind: 'round', roundId: id },
        ),
        request({ kind: 'reset' }),
      ],
      expected: [true, true, true],
    });
  });

  test('what it refuses', () => {
    assert({
      given:
        'a blank message, no decisions, a Round with no id and an unknown field',
      should: 'refuse each',
      actual: [
        request({ kind: 'message', text: '   ', openDocumentIds: [] }),
        request({ kind: 'decisions', decisions: [], openDocumentIds: [] }),
        request({ kind: 'reset' }, { kind: 'round' }),
        request({ kind: 'reset', also: true }),
      ],
      expected: [false, false, false, false],
    });
  });
});

describe('assistantTurnEventSchema', () => {
  test('every event', () => {
    assert({
      given: 'one of each event a turn streams',
      should: 'accept each',
      actual: [
        event({ type: 'turn-started' }),
        event({ type: 'waiting' }),
        event({ type: 'text', text: 'Here' }),
        event({
          type: 'tool-started',
          callId: 'c1',
          tool: 'read',
          summary: 'Reading',
        }),
        event({
          type: 'tool-finished',
          callId: 'c1',
          summary: 'Editing',
          outcome: 'refused',
          reason: 'stale',
        }),
        event({ type: 'drive-changed', change: 'created', documentId: id }),
        event({
          type: 'action',
          action: {
            kind: 'proposal',
            actionId: id,
            documentId: id,
            title: 'Neg case',
            proposal: {
              start: 1,
              removed: [],
              added: ['<p>', 'x', '</p>'],
              before: null,
            },
          },
        }),
        event({
          type: 'action',
          action: {
            kind: 'confirmation',
            actionId: id,
            summary: 'Delete “Old”',
          },
        }),
        event({ type: 'turn-ended', reason: 'awaiting-member' }),
      ].every(Boolean),
      expected: true,
    });
  });

  test('no counts', () => {
    assert({
      given: 'an ending that carries token counts, and an unknown refusal',
      should: 'refuse both',
      actual: [
        event({ type: 'turn-ended', reason: 'answered', tokens: 12 }),
        event({
          type: 'tool-finished',
          callId: 'c1',
          summary: 'Editing',
          outcome: 'refused',
          reason: 'because',
        }),
      ],
      expected: [false, false],
    });
  });
});

describe('assistantConversationSchema', () => {
  test('a conversation read back', () => {
    assert({
      given:
        'a member entry, an assistant entry of a tool then words, and nothing pending',
      should: 'be accepted',
      actual: assistantConversationSchema.safeParse({
        v: 1,
        entries: [
          { from: 'member', text: 'Find it' },
          {
            from: 'assistant',
            parts: [
              {
                kind: 'tool',
                callId: 'c1',
                tool: 'read',
                summary: 'Read “Neg case”',
                outcome: 'done',
              },
              { kind: 'text', text: 'Found.' },
            ],
          },
        ],
        pending: [],
      }).success,
      expected: true,
    });
  });
});
