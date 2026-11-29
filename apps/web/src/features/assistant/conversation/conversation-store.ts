import { z } from 'zod';
import {
  assistantPendingActionSchema,
  assistantRefusals,
  type AssistantPlace,
} from '@daisy/protocol/assistant-turn';
import { documentSourceSchema } from '@daisy/protocol/document-source';
import { compact } from './compaction';
import { emptyConversation, type Conversation } from './conversation';

/** Whose conversation, and where: a member has one per place. */
export type ConversationKey = {
  readonly actorId: string;
  readonly place: AssistantPlace;
};

/**
 * Where conversations are kept. The Assistant knows only this: that a
 * conversation can be loaded, saved and cleared, and that one turn at a time
 * holds it. What keeps it, and for how long, is the implementation's.
 */
export type ConversationStore = {
  readonly load: (key: ConversationKey) => Promise<Conversation>;
  readonly save: (
    key: ConversationKey,
    conversation: Conversation,
  ) => Promise<void>;
  readonly clear: (key: ConversationKey) => Promise<void>;
  /** True when this turn now holds the conversation. */
  readonly claim: (key: ConversationKey, seconds: number) => Promise<boolean>;
  readonly release: (key: ConversationKey) => Promise<void>;
};

const callSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  input: z.record(z.string(), z.unknown()),
});
const fromSchema = z.strictObject({
  ref: z.string(),
  title: z.string(),
  source: documentSourceSchema.nullable(),
});

/** A conversation as it is serialized: version 1. Anything else reads as none. */
const storedSchema = z.strictObject({
  v: z.literal(1),
  messages: z.array(
    z.discriminatedUnion('role', [
      z.strictObject({ role: z.literal('member'), text: z.string() }),
      z.strictObject({
        role: z.literal('assistant'),
        text: z.string(),
        calls: z.array(callSchema),
      }),
      z.strictObject({
        role: z.literal('tool'),
        callId: z.string(),
        tool: z.string(),
        summary: z.string(),
        outcome: z.enum(['done', 'refused', 'failed', 'pending']),
        reason: z.enum(assistantRefusals).optional(),
        text: z.string(),
      }),
    ]),
  ),
  clips: z.array(
    z.strictObject({
      id: z.string(),
      lines: z.array(z.string()),
      from: fromSchema,
    }),
  ),
  fetched: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      html: z.string(),
      source: documentSourceSchema,
    }),
  ),
  seenUrls: z.array(z.string()),
  pending: z.array(
    z.strictObject({
      action: assistantPendingActionSchema,
      callId: z.string(),
      tool: z.string(),
      input: z.record(z.string(), z.unknown()),
    }),
  ),
});

export const serializeConversation = (conversation: Conversation): string =>
  JSON.stringify({ v: 1, ...conversation });

/**
 * A stored conversation, or an empty one when nothing readable is stored. A
 * shape this build does not know is a conversation it cannot continue, and
 * forgetting it is the whole cost.
 */
export function parseConversation(body: string | null): Conversation {
  if (body === null) return emptyConversation;
  try {
    const parsed = storedSchema.safeParse(JSON.parse(body));
    if (!parsed.success) return emptyConversation;
    const { v: _version, ...conversation } = parsed.data;
    void _version;
    return conversation as Conversation;
  } catch {
    return emptyConversation;
  }
}

/** The key segment a place is stored under. */
const placeKey = (place: AssistantPlace) =>
  place.kind === 'prep' ? 'prep' : place.roundId;

type ConversationRedis = {
  readonly loadAssistantConversation: (key: {
    actorId: string;
    place: string;
  }) => Promise<string | null>;
  readonly saveAssistantConversation: (input: {
    actorId: string;
    place: string;
    body: string;
    ttlSeconds: number;
  }) => Promise<boolean>;
  readonly clearAssistantConversation: (key: {
    actorId: string;
    place: string;
  }) => Promise<void>;
  readonly claimAssistantTurn: (input: {
    actorId: string;
    place: string;
    ttlSeconds: number;
  }) => Promise<boolean>;
  readonly releaseAssistantTurn: (key: {
    actorId: string;
    place: string;
  }) => Promise<void>;
};

/**
 * Conversations in Redis: expendable, namespaced and expiring. A conversation
 * too large to store gives up, in order, its old tool results and the pages
 * it fetched but did not save, until it fits; what was said is kept.
 */
export function redisConversationStore(
  redis: ConversationRedis,
  ttlSeconds: number,
): ConversationStore {
  const at = (key: ConversationKey) => ({
    actorId: key.actorId,
    place: placeKey(key.place),
  });
  return {
    load: async (key) =>
      parseConversation(await redis.loadAssistantConversation(at(key))),
    async save(key, conversation) {
      const smaller = [
        conversation,
        compact(conversation, 200_000, 4),
        { ...compact(conversation, 50_000, 2), fetched: [], clips: [] },
      ];
      for (const candidate of smaller)
        if (
          await redis.saveAssistantConversation({
            ...at(key),
            body: serializeConversation(candidate),
            ttlSeconds,
          })
        )
          return;
    },
    clear: (key) => redis.clearAssistantConversation(at(key)),
    claim: (key, seconds) =>
      redis.claimAssistantTurn({ ...at(key), ttlSeconds: seconds }),
    release: (key) => redis.releaseAssistantTurn(at(key)),
  };
}
