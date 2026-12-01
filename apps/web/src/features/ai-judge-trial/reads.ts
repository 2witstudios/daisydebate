import { idSchema } from '@daisy/protocol/primitives';
import { aiJudgeTrialViewSchema } from '@daisy/protocol/ai-judge-trial';
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** The caller's own AI judge trial offer; any failure offers nothing (ADR 0933). */
export async function readAiJudgeTrial(
  fetch: FetchLike,
  roundId: string,
): Promise<boolean> {
  if (!idSchema.safeParse(roundId).success) return false;
  try {
    const response = await fetch(`/api/rounds/${roundId}/ai-judge-trial`, {
      method: 'GET',
    });
    if (!response.ok) return false;
    const parsed = aiJudgeTrialViewSchema.safeParse(await response.json());
    return parsed.success && parsed.data.premiumOffer === 'trial-used';
  } catch {
    return false;
  }
}
