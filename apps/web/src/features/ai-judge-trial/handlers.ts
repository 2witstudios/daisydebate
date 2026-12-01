import { idSchema } from '@daisy/protocol/primitives';
import type { AiJudgeTrialView } from '@daisy/protocol/ai-judge-trial';
import { parseValidated } from '../../server/http';
import {
  createRoundMemberGate,
  type RoundMemberRouteDependencies,
  type RoundCaller,
} from '../round-runtime/member-gate';

/** The host's own AI judge trial offer beside a Round's result; nothing for anyone else. */
export function createAiJudgeTrialHandlers(
  d: RoundMemberRouteDependencies & {
    readonly read: (
      caller: RoundCaller,
      roundId: string,
    ) => Promise<AiJudgeTrialView>;
  },
) {
  const run = createRoundMemberGate(d);
  return {
    getAiJudgeTrial: (request: Request, roundId: string) =>
      run(request, 'read', async (caller) =>
        Response.json(await d.read(caller, parseValidated(idSchema, roundId))),
      ),
  };
}
