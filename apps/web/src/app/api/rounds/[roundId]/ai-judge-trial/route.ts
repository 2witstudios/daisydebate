import { processRoute } from '../../../../../server/process-app';
import { aiJudgeTrialComposition } from '../../../../../features/ai-judge-trial/composition';
type Params = Awaited<
  RouteContext<'/api/rounds/[roundId]/ai-judge-trial'>['params']
>;

export const runtime = 'nodejs';
export const GET = processRoute.withParams(
  aiJudgeTrialComposition,
  (routes) =>
    (request, { roundId }: Params) =>
      routes.getAiJudgeTrial(request, roundId),
);
