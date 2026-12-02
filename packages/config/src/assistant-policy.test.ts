import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { z } from 'zod';
import { assistantFields } from './assistant-policy';

setupRitewayBun();

const schema = z.object(assistantFields);
const place = {
  model: 'anthropic/claude-sonnet-5.5',
  reasoning: 'low',
  maxSteps: 24,
  maxCallsPerStep: 8,
  externalCalls: 8,
  deadlineMs: 300_000,
  maxOutputTokens: 8_000,
  contextChars: 400_000,
};
const policy = {
  prep: place,
  round: { ...place, maxSteps: 6, externalCalls: 0, deadlineMs: 45_000 },
  conversationTtlSeconds: 86_400,
  turnsPerDay: 300,
};
const read = (value: unknown) =>
  schema.safeParse({ ASSISTANT_POLICY: JSON.stringify(value) }).success;

describe('ASSISTANT_POLICY', () => {
  test('absent', () => {
    assert({
      given: 'no policy and no search key',
      should: 'leave the Assistant off, with nothing defaulted',
      actual: schema.parse({}),
      expected: {},
    });
  });

  test('a whole policy', () => {
    assert({
      given: 'a policy naming each place’s model and budgets',
      should: 'be read as written',
      actual: schema.parse({ ASSISTANT_POLICY: JSON.stringify(policy) })
        .ASSISTANT_POLICY,
      expected: policy,
    });
  });

  test('what it refuses', () => {
    assert({
      given:
        'a missing place, a zero step budget, a turn longer than ten minutes, an unknown field and text that is not JSON',
      should: 'refuse each',
      actual: [
        read({ ...policy, round: undefined }),
        read({ ...policy, prep: { ...place, maxSteps: 0 } }),
        read({ ...policy, prep: { ...place, deadlineMs: 600_001 } }),
        read({ ...policy, extra: 1 }),
        schema.safeParse({ ASSISTANT_POLICY: '{not json' }).success,
      ],
      expected: [false, false, false, false, false],
    });
  });
});
