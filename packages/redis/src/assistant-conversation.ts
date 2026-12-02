import type { RedisTransport } from './transport';
import { redisKey } from './redis-key';

/** The largest conversation stored, in characters; a larger one is not saved. */
export const ASSISTANT_CONVERSATION_MAX_CHARS = 1_500_000;

type Place = {
  /** The member's actor: a conversation is theirs alone. */
  readonly actorId: string;
  /** `prep`, or the Round the conversation is opened in. */
  readonly place: string;
};

const positiveSeconds = (ttlSeconds: number) => {
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1)
    throw new Error('TTL must be a positive integer');
  return String(ttlSeconds);
};

/**
 * The Assistant's conversations (ADR: the Assistant). A member has one per
 * place, held as one opaque value with an expiry, so a conversation left
 * alone is forgotten and nothing durable is kept. The body is the feature's
 * own serialization: this module never reads it. One turn runs per
 * conversation at a time, admitted by `SET NX EX`; the claim's expiry outlasts
 * a turn's deadline, so a turn that dies cannot hold the conversation shut.
 */
export function createAssistantConversationOperations({
  client,
  namespace,
  reportFailure,
}: {
  readonly client: RedisTransport;
  readonly namespace: string;
  readonly reportFailure: (operation: string) => void;
}) {
  const key = (kind: 'conversation' | 'turn', { actorId, place }: Place) =>
    redisKey(namespace, 'assistant', kind, actorId, place);
  const attempt = async <T>(operation: string, run: () => Promise<T>) => {
    try {
      await client.connect();
      return await run();
    } catch (error) {
      reportFailure(operation);
      throw error;
    }
  };
  return {
    loadAssistantConversation: (place: Place): Promise<string | null> =>
      attempt('loadAssistantConversation', () =>
        client.get(key('conversation', place)),
      ),
    /** False when the body is past the cap: nothing is written. */
    saveAssistantConversation: (
      input: Place & { readonly body: string; readonly ttlSeconds: number },
    ): Promise<boolean> => {
      const ttl = positiveSeconds(input.ttlSeconds);
      if (input.body.length > ASSISTANT_CONVERSATION_MAX_CHARS)
        return Promise.resolve(false);
      return attempt('saveAssistantConversation', async () => {
        await client.send('SET', [
          key('conversation', input),
          input.body,
          'EX',
          ttl,
        ]);
        return true;
      });
    },
    clearAssistantConversation: (place: Place): Promise<void> =>
      attempt('clearAssistantConversation', async () => {
        await client.del(key('conversation', place));
      }),
    /** True when this turn now holds the conversation, false while another does. */
    claimAssistantTurn: (
      input: Place & { readonly ttlSeconds: number },
    ): Promise<boolean> => {
      const ttl = positiveSeconds(input.ttlSeconds);
      return attempt(
        'claimAssistantTurn',
        async () =>
          (await client.send('SET', [
            key('turn', input),
            '1',
            'NX',
            'EX',
            ttl,
          ])) === 'OK',
      );
    },
    releaseAssistantTurn: (place: Place): Promise<void> =>
      attempt('releaseAssistantTurn', async () => {
        await client.del(key('turn', place));
      }),
  };
}
