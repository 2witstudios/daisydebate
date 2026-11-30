import { roundStatuses } from '@daisy/protocol/round';
import { createAppError } from '@daisy/errors';
import {
  analysisWorkSchema,
  type AnalysisWork,
} from '@daisy/protocol/round-analysis-work';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from './tx';
import { query } from './raw-rows';
import { youthRoundSql } from './youth-round-sql';
import { usageHoldingStates, usageKinds } from '@daisy/protocol/billing';
import { listedWord, listedWords } from './lifecycle-sql';
const instant = z
  .union([z.date(), z.string()])
  .transform((value) => new Date(value).toISOString());
const factsSchema = z.object({
  status: z.enum(roundStatuses),
  completed_at: instant.nullable(),
  frozen: z.boolean(),
  lines: z.coerce.number().int().nonnegative(),
  analysis: analysisWorkSchema.nullable(),
  youth: z.boolean(),
  free_trial: z.boolean(),
});
/** Frozen evidence availability and the seat's one requested/terminal identity; never ballots. */
export type RoundAnalysisFacts = {
  readonly status: string;
  readonly completedAt: string | null;
  readonly frozen: boolean;
  readonly lines: number;
  readonly analysis: AnalysisWork | null;
  /** A Youth Round (ADR 0157): its page makes no Premium offer (ADR 0933). */
  readonly youth: boolean;
  /** This seat's report was its account's free trial analysis (DEC-515). */
  readonly freeTrial: boolean;
};
export async function readRoundAnalysisFacts(
  reader: Tx,
  seat: { readonly roundId: string; readonly roundParticipantId: string },
): Promise<RoundAnalysisFacts> {
  const [row] = await query(
    reader,
    factsSchema,
    sql`select r.status,r.completed_at,
    exists(select 1 from round_transcript_freezes z where z.round_id=r.id and (a.freeze_revision is null or a.freeze_revision=z.revision)) as frozen,
    (select count(*) from utterances u where u.round_id=r.id) as lines,a.work as analysis,
    ${youthRoundSql(sql`r.id`)} as youth,
    exists(select 1 from usage_reservations u join round_participants p on p.id=${seat.roundParticipantId}
      where u.actor_id=p.actor_id and u.round_id=r.id and u.kind=${listedWord(usageKinds, 'round_analysis')}
      and u.source->>'kind'='lifetime' and u.state->>'kind' in ${listedWords(usageHoldingStates, usageHoldingStates)}) as free_trial
    from rounds r left join round_analyses a on a.round_id=r.id and a.round_participant_id=${seat.roundParticipantId}
    where r.id=${seat.roundId}`,
  );
  if (!row) throw createAppError('NOT_FOUND');
  const facts = row;
  return {
    status: facts.status,
    completedAt: facts.completed_at,
    frozen: facts.frozen,
    lines: facts.lines,
    analysis: facts.analysis,
    youth: facts.youth,
    freeTrial: facts.free_trial,
  };
}
