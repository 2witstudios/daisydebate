import { defineComposition } from '../../server/composition';
import type { App } from '../../server/app';
import { composeRoundMemberDependencies } from '../round-runtime/member-composition';
import { createAiJudgeTrialHandlers } from './handlers';
import { aiJudgeTrialView } from './offer';

function composeAiJudgeTrialRoutes(app: App) {
  return createAiJudgeTrialHandlers({
    ...composeRoundMemberDependencies(app),
    read: async (caller, roundId) =>
      aiJudgeTrialView(await app.database.readOwnAiJudgeTrial(caller, roundId)),
  });
}

/** ai-judge-trial: its route file binds here (`processRoute`). */
export const aiJudgeTrialComposition = defineComposition(
  'ai-judge-trial',
  (app) => composeAiJudgeTrialRoutes(app),
);
