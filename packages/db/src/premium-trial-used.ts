import { createId } from '@paralleldrive/cuid2';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { accountIsAdult } from './account-age';
import { freeTrialHeld } from './free-trial-held';
import { oweNotifications } from './notifications/owe';
import { query } from './raw-rows';
import type { Tx } from './tx';
import { youthRoundSql } from './youth-round-sql';

/**
 * A member's free trial of `trial` was just spent on this Round (ADR 0941
 * §8): their analysis of it was delivered, or the decision of the casual
 * Round their free AI judge decided was released. Owes them the trial-used
 * notification, whose email offers Premium the next day while the offer
 * still stands. Nothing when the Round's reservation for them is not their
 * lifetime trial, and the youth rule (LAUNCH-11): never to an account that
 * is not an adult, never about a Youth Round. Once per member and Round.
 */
export async function owePremiumTrialUsed(
  tx: Tx,
  input: {
    readonly trial: 'round_analysis' | 'casual_ai_judge';
    readonly roundId: string;
    readonly actorId: string;
    readonly at: string;
  },
): Promise<void> {
  const round = sql`${input.roundId}`;
  const members = await query(
    tx,
    z.object({ user_id: z.string() }),
    sql`select a.user_id from actors a
      join users u on u.id=a.user_id and u.deleted_at is null
      where a.id=${input.actorId}
        and ${freeTrialHeld(input.trial, sql`a.id`, round)}
        and ${accountIsAdult(sql`a.user_id`)}
        and not ${youthRoundSql(round)}`,
  );
  await oweNotifications(tx, {
    kind: 'premium_trial_used',
    subject: { round_id: input.roundId },
    recipients: members.map((member) => ({
      userId: member.user_id,
      about: null,
    })),
    at: input.at,
    nextId: createId,
  });
}
