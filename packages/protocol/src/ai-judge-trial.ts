import { z } from 'zod';

/**
 * The host's own read beside a Round's result (DEC-515): `trial-used` when
 * this Round's AI judge was their free trial and they hold no AI judging
 * now, so the page offers Premium. Null on a Youth Round, for a Premium
 * holder, for anyone but the host, or when the read cannot tell.
 */
export const aiJudgeTrialViewSchema = z.strictObject({
  premiumOffer: z.literal('trial-used').nullable(),
});
export type AiJudgeTrialView = z.infer<typeof aiJudgeTrialViewSchema>;
