import { lookup } from 'node:dns/promises';
import { instantMs } from '@daisy/clock';
import { isAppError } from '@daisy/errors';
import { roundTranscriptReadSchema } from '@daisy/protocol/round-transcript';
import { defineComposition } from '../../server/composition';
import type { App } from '../../server/app';
import { memberHttpBoundary } from '../auth/member-boundary';
import { createDocumentOperations } from '../documents/document-operations';
import { routeReleaseFor } from '../flags/route-release';
import { roundReadsOf } from '../round-runtime/composition';
import { redisConversationStore } from './conversation/conversation-store';
import { openRouterModel } from './model/openrouter-model';
import { roundFactsOf, roundTranscriptOf } from './round/round-facts';
import type { RoundReader } from './round/round-reader';
import { createTurnHandlers } from './turn-handlers';
import { createWeb } from './web/create-web';

/** A read the Round refused answers as nothing there; anything else is a failure. */
const orAbsent = async <T>(read: () => Promise<T>): Promise<T | null> => {
  try {
    return await read();
  } catch (error) {
    if (
      isAppError(error) &&
      (error.code === 'NOT_FOUND' || error.code === 'AUTHORIZATION')
    )
      return null;
    throw error;
  }
};

/** The Round as the Assistant reads it: through the round runtime's own protected reads. */
const roundReaderOf = (app: App): RoundReader => {
  const reads = roundReadsOf(app);
  return {
    facts: (principal, roundId) =>
      orAbsent(async () =>
        roundFactsOf(
          await reads.view(principal, roundId),
          principal.actorId,
          instantMs(app.clock.now()),
        ),
      ),
    transcript: (principal, roundId) =>
      orAbsent(async () =>
        roundTranscriptOf(
          roundTranscriptReadSchema.parse(
            await reads.transcript(principal, roundId),
          ),
        ),
      ),
  };
};

/**
 * assistant: its route files bind here (`processRoute`). This is the only
 * module that knows every part: the turn and the gate know no tool, a tool
 * knows no other, and the vendors sit behind the model and web ports.
 */
export const assistantComposition = defineComposition('assistant', (app) => {
  const policy = app.config.ASSISTANT_POLICY;
  const released = routeReleaseFor(app);
  return createTurnHandlers({
    ...memberHttpBoundary(app),
    policy,
    released: (userId) => released('prep-assistant', userId),
    store: redisConversationStore(
      app.redis,
      policy?.conversationTtlSeconds ?? 1,
    ),
    modelFor: (place) => {
      if (!policy) throw new Error('The Assistant is not configured');
      return openRouterModel(app.aiVoice(), policy[place]);
    },
    ports: {
      documents: createDocumentOperations({
        store: app.database,
        clock: app.clock,
        ids: app.ids,
      }),
      round: roundReaderOf(app),
      web: createWeb({
        searchKey: app.config.BRAVE_SEARCH_API_KEY,
        fetch: app.fetch,
        resolve: async (host) =>
          (await lookup(host, { all: true })).map((found) => found.address),
        waits: app.waits,
      }),
    },
    clock: app.clock,
    ids: app.ids,
    waits: app.waits,
  });
});
