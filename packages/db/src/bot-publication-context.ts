import { and, eq, sql, type SQL } from 'drizzle-orm';
import { createAppError, createRefusal } from '@daisy/errors';
import { isJudgeSeat } from '@daisy/protocol/seats';
import { lockRoundAgentContext } from './round-agent-runs';
import { readDatabaseTime } from './database-clock';
import { requireLeaseToken } from './lease';
import { agentRuns } from './schema/agent-runs';
import { roundBotPublications } from './schema/round-bot-publications';
import type { Tx } from './tx';
import { query } from './raw-rows';
import { z } from 'zod';

export type BotPublicationScope = {
  readonly roundId: string;
  readonly roundParticipantId: string;
  readonly segmentId: string;
  readonly agentRunId: string;
  readonly serviceId: string;
  readonly publicationEpoch: number;
};
/** Speaking interval `i` is open over [`before`, `after`]. */
const intervalOpen = (before: SQL, after: SQL) =>
  sql`i.started_at<=${before} and (i.ended_at is null or ${after}<i.ended_at)`;
/**
 * Segment `s` is in progress over [`before`, `after`]: started, not ended,
 * and within its duration. The one definition of a live segment, for
 * publication's speaking window and hearing alike.
 */
const segmentInProgress = (before: SQL, after: SQL) =>
  sql`s.started_at<=${before} and ${after}<least(coalesce(s.ended_at,'infinity'::timestamptz),s.due_at)`;
/** A platform incident holds every microphone, and no answer is bought for a held speech. */
async function refuseDuringIncident(tx: Tx, roundId: string) {
  const rows = await query(
    tx,
    z.object({ present: z.literal(1) }),
    sql`select 1 as present from rounds where id=${roundId} and runtime_state->'incident'->>'phase'<>'none'`,
  );
  if (rows.length > 0) throw createRefusal('CONFLICT', 'platform-incident');
}
/** When the segment a bot speaks in is due now; a resumed speech is due later than it was. */
export async function botSegmentDueAt(
  tx: Tx,
  target: Pick<BotPublicationScope, 'roundId' | 'segmentId'>,
): Promise<string> {
  const rows = await query(
    tx,
    z.object({ due_at: z.union([z.string(), z.date()]) }),
    sql`select due_at from round_segments where round_id=${target.roundId} and id=${target.segmentId}`,
  );
  if (!rows[0]) throw createAppError('CONFLICT');
  return new Date(rows[0].due_at).toISOString();
}
/** Latest actual played scope authenticates control, including unresolved historical attendance. */
export async function requireBotControlSegment(
  tx: Tx,
  target: Pick<BotPublicationScope, 'roundId' | 'segmentId'>,
) {
  const rows = await query(
    tx,
    z.object({ present: z.literal(1) }),
    sql`select 1 as present from round_segments s
    where s.round_id=${target.roundId} and s.id=${target.segmentId}
      and s.started_at<=clock_timestamp()
      and not exists(select 1 from round_segments later where later.round_id=s.round_id
        and later.sequence>s.sequence and later.started_at is not null) limit 1`,
  );
  if (rows.length !== 1)
    throw createAppError('CONFLICT', 'Worker segment changed');
}
/**
 * The vendor room a bot's publisher joined is still its session's: a retired
 * room hears nobody (ADR 0110). The one check every bot speech path shares.
 */
export async function requireBotRoom(
  tx: Tx,
  target: Pick<BotPublicationScope, 'roundId'>,
  room: string,
) {
  const named = await query(
    tx,
    z.object({ present: z.literal(1) }),
    sql`select 1 as present from media_sessions where round_id=${target.roundId} and room_name=${room} limit 1`,
  );
  if (named.length !== 1) throw createRefusal('CONFLICT', 'bot-room-changed');
}
/** The seat holds an open floor now, in its live segment, with no incident. */
export async function requireBotSpeakingWindow(
  tx: Tx,
  target: Pick<
    BotPublicationScope,
    'roundId' | 'roundParticipantId' | 'segmentId'
  >,
) {
  await refuseDuringIncident(tx, target.roundId);
  const now = sql`clock_timestamp()`;
  const rows = await query(
    tx,
    z.object({ present: z.literal(1) }),
    sql`select 1 as present from round_speaking_intervals i
    join round_segments s on s.id=i.segment_id and s.round_id=i.round_id
    where i.round_id=${target.roundId} and i.segment_id=${target.segmentId} and i.round_participant_id=${target.roundParticipantId}
      and ${intervalOpen(now, now)}
      and ${segmentInProgress(now, now)} limit 1`,
  );
  if (rows.length !== 1)
    throw createAppError('CONFLICT', 'Bot speaking authority changed');
}
/**
 * Where a point of information's own line may be prepared (BOTI-3, BOTI-4):
 * its Round froze bot interjections on, and the claim's segment is live with
 * no incident. An opponent prepares its question before it holds any floor,
 * and the speaker its reply while it holds its own; neither is published
 * here, so playing either still needs the floor (`requireBotSpeakingWindow`).
 */
export async function requireBotPointWindow(
  tx: Tx,
  target: Pick<BotPublicationScope, 'roundId' | 'segmentId'>,
) {
  await refuseDuringIncident(tx, target.roundId);
  const now = sql`clock_timestamp()`;
  const rows = await query(
    tx,
    z.object({ present: z.literal(1) }),
    sql`select 1 as present from rounds r
    join round_segments s on s.round_id=r.id
    where r.id=${target.roundId} and s.id=${target.segmentId} and r.bot_interjections
      and ${segmentInProgress(now, now)} limit 1`,
  );
  if (rows.length !== 1)
    throw createAppError('CONFLICT', 'Bot point authority changed');
}
/**
 * The claim's segment and floor in one read, for the media projection:
 * `null` when the segment is not live, else whether the seat holds an open
 * speaking interval in it now.
 */
export async function readBotSegmentFloor(
  tx: Tx,
  target: Pick<
    BotPublicationScope,
    'roundId' | 'roundParticipantId' | 'segmentId'
  >,
) {
  const now = sql`clock_timestamp()`;
  const [row] = await query(
    tx,
    z.object({ floor: z.boolean() }),
    sql`select exists(select 1 from round_speaking_intervals i
      where i.round_id=s.round_id and i.segment_id=s.id and i.round_participant_id=${target.roundParticipantId}
        and ${intervalOpen(now, now)}) as floor
    from round_segments s
    where s.round_id=${target.roundId} and s.id=${target.segmentId}
      and ${segmentInProgress(now, now)} limit 1`,
  );
  return row ? { floor: row.floor } : null;
}
/** A bot seat asking for media: to publish, or (`hearing`) only to listen. */
export type BotMediaPrincipal = {
  readonly kind: 'bot';
  readonly scope: BotPublicationScope;
  readonly token: string;
  /**
   * The seat's own listen-only hearing (ISSUE-764): admitted on its live
   * claim, then by the projected hearing seats (`mediaHearingSeats`: base
   * eligibility, a live claim within its live segment). Only publication
   * needs the floor.
   */
  readonly hearing?: true;
};
/**
 * The bot media request's own claim, under its locks: the live claim, then
 * the floor to publish or a live segment to hear. A live segment has one
 * definition (`readBotSegmentFloor`), which the projection reads too; here
 * it refuses inside the binding's transaction, so a refused request writes
 * nothing. Whether a hearing seat may hear at all (base eligibility) is the
 * projection's rule (`mediaHearingSeats`), which every hearing admission
 * also reads.
 */
export async function verifyBotMediaPrincipal(
  tx: Tx,
  principal: BotMediaPrincipal,
) {
  await verifyLockedBotWorker(tx, principal.scope, principal.token);
  if (!principal.hearing) return requireBotSpeakingWindow(tx, principal.scope);
  if (!(await readBotSegmentFloor(tx, principal.scope)))
    throw createAppError('CONFLICT', 'Bot segment is not live');
}
export function requireClaimScope<
  Claim extends Pick<
    typeof roundBotPublications.$inferSelect,
    'publicationEpoch' | 'agentRunId' | 'segmentId'
  >,
>(
  claim: Claim | undefined,
  scope: BotPublicationScope,
): asserts claim is Claim {
  if (
    !claim ||
    claim.publicationEpoch !== scope.publicationEpoch ||
    claim.agentRunId !== scope.agentRunId ||
    claim.segmentId !== scope.segmentId
  )
    throw createAppError('CONFLICT');
}
export function requireRunScope<
  Run extends Pick<
    typeof agentRuns.$inferSelect,
    'endedAt' | 'kind' | 'configurationSnapshot'
  >,
>(run: Run | undefined, scope: BotPublicationScope): asserts run is Run {
  if (
    !run ||
    run.endedAt !== null ||
    !['speech', 'cross_ex'].includes(run.kind)
  )
    throw createAppError('AUTHORIZATION');
  const keys = [
    'roundId',
    'roundParticipantId',
    'segmentId',
    'serviceId',
    'publicationEpoch',
  ] as const;
  if (keys.some((key) => run.configurationSnapshot[key] !== scope[key]))
    throw createAppError('AUTHORIZATION');
}
export async function verifyLockedBotWorker(
  tx: Tx,
  scope: BotPublicationScope,
  token: string,
) {
  if (scope.serviceId !== `agent-run:${scope.agentRunId}`)
    throw createAppError('AUTHORIZATION');
  const context = await lockRoundAgentContext(
    tx,
    scope.roundId,
    scope.roundParticipantId,
  );
  if (context.round.status !== 'active' || isJudgeSeat(context.seat.seat))
    throw createAppError('AUTHORIZATION');
  const [run] = await tx
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.id, scope.agentRunId),
        eq(agentRuns.roundParticipantId, scope.roundParticipantId),
      ),
    )
    .for('update');
  const [claim] = await tx
    .select()
    .from(roundBotPublications)
    .where(
      and(
        eq(roundBotPublications.roundId, scope.roundId),
        eq(roundBotPublications.roundParticipantId, scope.roundParticipantId),
      ),
    )
    .for('update');
  requireClaimScope(claim, scope);
  requireLeaseToken(token, claim.leaseTokenDigest);
  const now = await readDatabaseTime(tx);
  if (claim.leaseExpiresAt.getTime() <= now.getTime())
    throw createAppError('CONFLICT', 'Publication lease expired');
  requireRunScope(run, scope);
  return { ...context, run, claim, now };
}
