import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { ASSISTANT_CONVERSATION_MAX_CHARS } from './assistant-conversation';
import { createTestRedis } from './redis.test-support';

setupRitewayBun();

const prep = { actorId: 'actor1', place: 'prep' };
const round = { actorId: 'actor1', place: 'round9' };

describe('assistant conversations', () => {
  test('one conversation per member and place, with an expiry', async () => {
    const { redis, commands } = createTestRedis();
    await redis.saveAssistantConversation({
      ...prep,
      body: '{"a":1}',
      ttlSeconds: 60,
    });
    await redis.saveAssistantConversation({
      ...round,
      body: '{"b":2}',
      ttlSeconds: 60,
    });
    assert({
      given: 'a conversation saved in Prep and another in a Round',
      should: 'keep them apart, each under a namespaced key that expires',
      actual: {
        prep: await redis.loadAssistantConversation(prep),
        round: await redis.loadAssistantConversation(round),
        other: await redis.loadAssistantConversation({
          ...prep,
          actorId: 'actor2',
        }),
        command: commands.find(({ command }) => command === 'SET'),
      },
      expected: {
        prep: '{"a":1}',
        round: '{"b":2}',
        other: null,
        command: {
          command: 'SET',
          args: [
            'test:v1:assistant:conversation:actor1:prep',
            '{"a":1}',
            'EX',
            '60',
          ],
        },
      },
    });
  });

  test('a body past the cap', async () => {
    const { redis } = createTestRedis();
    const saved = await redis.saveAssistantConversation({
      ...prep,
      body: 'x'.repeat(ASSISTANT_CONVERSATION_MAX_CHARS + 1),
      ttlSeconds: 60,
    });
    assert({
      given: 'a conversation larger than the cap',
      should: 'write nothing and say so',
      actual: [saved, await redis.loadAssistantConversation(prep)],
      expected: [false, null],
    });
  });

  test('clearing', async () => {
    const { redis } = createTestRedis();
    await redis.saveAssistantConversation({
      ...prep,
      body: '{}',
      ttlSeconds: 60,
    });
    await redis.clearAssistantConversation(prep);
    assert({
      given: 'a conversation that was cleared',
      should: 'be gone',
      actual: await redis.loadAssistantConversation(prep),
      expected: null,
    });
  });

  test('one turn at a time', async () => {
    const { redis } = createTestRedis();
    const first = await redis.claimAssistantTurn({ ...prep, ttlSeconds: 30 });
    const second = await redis.claimAssistantTurn({ ...prep, ttlSeconds: 30 });
    const elsewhere = await redis.claimAssistantTurn({
      ...round,
      ttlSeconds: 30,
    });
    await redis.releaseAssistantTurn(prep);
    const after = await redis.claimAssistantTurn({ ...prep, ttlSeconds: 30 });
    assert({
      given:
        'two turns claiming one conversation, one claiming another, then a release',
      should:
        'admit the first, refuse the second, admit the other place, and admit again once released',
      actual: [first, second, elsewhere, after],
      expected: [true, false, true, true],
    });
  });

  test('a time to live that is not one', async () => {
    const { redis } = createTestRedis();
    const refused = (ttlSeconds: number) => {
      try {
        void redis.claimAssistantTurn({ ...prep, ttlSeconds });
        return false;
      } catch {
        return true;
      }
    };
    assert({
      given: 'a zero and a fractional time to live',
      should: 'refuse both before anything is sent',
      actual: [refused(0), refused(1.5)],
      expected: [true, true],
    });
  });
});
