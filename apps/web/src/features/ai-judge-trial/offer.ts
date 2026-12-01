import type { RoomStore } from '@daisy/db/stores/rooms';
import type { AiJudgeTrialView } from '@daisy/protocol/ai-judge-trial';

/** The host's facts about a Round's AI judge, as the store reads them; null for anyone else. */
export type AiJudgeTrialRead = Awaited<
  ReturnType<RoomStore['readOwnAiJudgeTrial']>
>;

/**
 * The moment the AI judge trial is used up (DEC-515): beside the result of
 * the casual Round its host's free AI judge decided, while the host still
 * holds no AI judging. Never on a Youth Round (ADR 0933), never for anyone
 * but the host.
 */
export function aiJudgeTrialView(read: AiJudgeTrialRead): AiJudgeTrialView {
  const used =
    read !== null &&
    read.casual &&
    read.completed &&
    !read.youth &&
    read.spentHere &&
    read.allowance.kind === 'refuse' &&
    read.allowance.reason === 'free-limit-reached';
  return { premiumOffer: used ? 'trial-used' : null };
}
