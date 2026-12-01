import { and, count, eq, sql } from 'drizzle-orm';
import type { BotPublicationScope } from './bot-publication-context';
import { pointPartOf } from './bot-segment-record';
import type { RoundHydration } from './round-hydration';
import { agentRuns } from './schema/agent-runs';
import type { Tx } from './tx';

/**
 * The most point lines a seat buys language for in one speech: an
 * opponent's two questions, or a speaker's two replies (a 7:00 speech takes
 * two points), each with one retry. A restart rebuilds from the stored
 * Round, so it never needs more.
 */
export const MAX_POINT_LINES = 4;

/**
 * Whether a point of information's line may be bought for this seat now
 * (BOTI-3, BOTI-4), bounded on the server: only in a speech that takes
 * points and only for a seat with a part in them (the speech's owner or a
 * seat its policy lets offer), and at most `MAX_POINT_LINES` language
 * answers per seat per speech. A point's voice has no count of its own: the
 * seat's spoken-characters budget (`readSpoken`) bounds every voice it buys.
 */
export async function pointLineAdmission(
  tx: Tx,
  scope: Pick<
    BotPublicationScope,
    'roundId' | 'segmentId' | 'roundParticipantId'
  >,
  context: {
    readonly round: RoundHydration;
    readonly seat: RoundHydration['participants'][number];
  },
  kind: 'language' | 'tts',
): Promise<'admitted' | 'no-part' | 'spent'> {
  const segment = context.round.segments.find(
    (one) => one.id === scope.segmentId,
  );
  if (
    segment?.type !== 'speech' ||
    pointPartOf(context.round, context.seat, segment.sequence) === null
  )
    return 'no-part';
  if (kind === 'tts') return 'admitted';
  const [bought] = await tx
    .select({ lines: count() })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.roundParticipantId, scope.roundParticipantId),
        eq(agentRuns.kind, 'speech'),
        sql`${agentRuns.configurationSnapshot}->>'segmentId' = ${scope.segmentId}`,
        sql`${agentRuns.configurationSnapshot}->>'line' = 'point'`,
      ),
    );
  return (bought?.lines ?? 0) >= MAX_POINT_LINES ? 'spent' : 'admitted';
}
