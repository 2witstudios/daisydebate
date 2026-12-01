import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isRoundCompleted } from '@daisy/protocol/round';
import { freeTrialHeld } from './free-trial-held';
import { query } from './raw-rows';
import { rounds } from './schema/rounds';
import type { Tx } from './tx';
import { youthRoundSql } from './youth-round-sql';

/**
 * Whether this Round's AI judge was its host's free trial (DEC-515), for the
 * offer beside its result. Null unless the caller hosted the Round, so no
 * other viewer learns how a Round was paid for.
 */
export type AiJudgeTrialFacts = {
  readonly casual: boolean;
  readonly completed: boolean;
  /** A Youth Round (ADR 0157): its page makes no offer (ADR 0933). */
  readonly youth: boolean;
  /** The host's free AI judge is held against this Round. */
  readonly spentHere: boolean;
};

export async function readAiJudgeTrialFacts(
  tx: Tx,
  input: { readonly actorId: string; readonly roundId: string },
): Promise<AiJudgeTrialFacts | null> {
  const [round] = await tx
    .select({
      hostActorId: rounds.createdByActorId,
      competitionType: rounds.competitionType,
      status: rounds.status,
      youth: youthRoundSql(sql`${rounds.id}`),
    })
    .from(rounds)
    .where(eq(rounds.id, input.roundId));
  if (!round || round.hostActorId !== input.actorId) return null;
  const [held] = await query(
    tx,
    z.object({ held: z.boolean() }),
    sql`select ${freeTrialHeld('casual_ai_judge', sql`${input.actorId}`, sql`${input.roundId}`)} as held`,
  );
  return {
    casual: round.competitionType === 'casual',
    completed: isRoundCompleted(round.status),
    youth: round.youth,
    spentHere: held?.held === true,
  };
}
