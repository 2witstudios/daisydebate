import type { App } from '../../../server/app';
import { aiJudgeTrialView } from '../../ai-judge-trial/offer';
import { canUseRoundAnalysis } from '../../round-analysis/authorization';
import { roundAnalysisView } from '../../round-analysis/policy';

type Member = { readonly userId: string; readonly actorId: string };

/**
 * Whether ADR 0941's trial-used offer still stands for this member on this
 * Round, by the very reads its pages use: the free AI judge's result
 * (`aiJudgeTrialView`) or the delivered free Round analysis
 * (`roundAnalysisView`) carries `trial-used`. A member who bought Premium
 * meanwhile, a Youth Round or any failed read offers nothing, so the
 * trial-used email is not sent (LAUNCH-11).
 */
export const trialOfferStands =
  (app: App) =>
  async (member: Member, roundId: string): Promise<boolean> => {
    const judgeOffer = async () =>
      aiJudgeTrialView(await app.database.readOwnAiJudgeTrial(member, roundId))
        .premiumOffer === 'trial-used';
    const analysisOffer = async () => {
      const { facts, allowance } = await app.database.readRoundAnalysis({
        caller: member,
        roundId,
        authorize: (access) =>
          canUseRoundAnalysis(access, 'round.analysis.read'),
      });
      if (facts.status !== 'completed') return false;
      const view = roundAnalysisView({
        facts,
        allowance,
        now: app.clock.now(),
        enabled: app.config.ROUND_ANALYSIS_POLICY !== undefined,
      });
      return view.status === 'ready' && view.premiumOffer === 'trial-used';
    };
    return (
      (await judgeOffer().catch(() => false)) ||
      (await analysisOffer().catch(() => false))
    );
  };
