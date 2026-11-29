import { defineComposition } from '../../server/composition';
import { eventBallotAccess } from '../round-ballots/audience';
import { captureRule } from '@daisy/debate-engine';
import { composeRoundMemberDependencies } from './member-composition';
import type { App } from '../../server/app';
import {
  liveLinkedAdults,
  withLinkedAdults,
} from '../spectating/linked-adults';
import { canReadTranscript, roundViewReader } from './reads';
import { createRoundHandlers } from './handlers';
import { createRoundRuntimeOperations } from './operations';
import { createRoundMediaRuntime } from '../round-media/composition';
import { recoveryFailureFields } from '../round-media/recovery-failure';
import { mediaConfigured } from './worker-policy';

/**
 * Media follows a committed floor at once (FAST-1), off the command's path: a
 * failure is logged, and the recovery tick still moves that floor.
 */
const followFloor = (app: App) => {
  if (!mediaConfigured(app.config)) return undefined;
  const media = createRoundMediaRuntime(app, app.waits);
  return (roundId: string) => {
    void media
      .operations()
      .floorMoved(roundId)
      .catch((error: unknown) =>
        app.logger.log(
          'round.media.floor_request_failed',
          { roundId, ...recoveryFailureFields(error) },
          'A committed floor waits for the recovery tick',
        ),
      );
  };
};

function composeRoundRoutes(app: App) {
  return createRoundHandlers({
    ...composeRoundMemberDependencies(app),
    operations: createRoundRuntimeOperations({
      store: app.database,
      nextSegmentId: () => app.ids.next(),
      floorMoved: followFloor(app),
    }),
    clock: app.clock,
    websocketEndpoint: app.websocketEndpoint,
    view: roundViewReader(app.database, liveLinkedAdults(app)),
    transcript: (caller, roundId) =>
      withLinkedAdults(
        caller,
        roundId,
        liveLinkedAdults(app),
        (youth, refused) =>
          app.database.readRoundTranscript({
            readEventDecision: (owner) =>
              eventBallotAccess(caller, owner).parts.includes('decision'),
            caller,
            roundId,
            captureRule,
            authorize: (round, account, authority) => {
              const allowed = canReadTranscript(
                caller,
                round,
                account,
                authority,
                youth,
              );
              if (!allowed) refused();
              return allowed;
            },
          }),
      ),
  });
}

/** rounds: its route files bind here (`processRoute`). */
export const roundComposition = defineComposition('rounds', (app) =>
  composeRoundRoutes(app),
);
