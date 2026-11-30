import { and, eq, inArray } from 'drizzle-orm';
import { grantWindows } from './capture-history';
import { speakingEndMs } from '@daisy/protocol/segment-end';
import { type CaptureRule } from '@daisy/protocol/capture-verdict';
import { actors } from './schema/actors';
import { roundParticipants } from './schema/round-participants';
import { roundSegments } from './schema/round-segments';
import { roundSpeakingIntervals } from './schema/round-speaking-intervals';
import { transcriptObservations } from './schema/transcript-segments';
import type { Tx } from './tx';

type Stream = {
  readonly segmentId: string;
  readonly roundParticipantId: string;
};
export const streamKey = (stream: Stream) =>
  JSON.stringify([stream.segmentId, stream.roundParticipantId]);
const groupBy = <T>(rows: readonly T[], of: (row: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const row of rows)
    groups.set(of(row), [...(groups.get(of(row)) ?? []), row]);
  return groups;
};

/**
 * The gaps of a Round's closed streams, as offsets into each speech, in a fixed
 * number of reads however many streams fell short. A closed stream's open grant
 * ended with its segment's speaking time: nothing more was owed.
 */
export async function closedStreamGaps(
  tx: Tx,
  roundId: string,
  streams: readonly Stream[],
  rule: CaptureRule,
  /**
   * Spans no capture worker held the Round's sessions, as epoch milliseconds:
   * a gap is split at them, and its parts inside are `lapsed` (ADR 0973). Only
   * the freeze's attribution passes them; every other reader sees gaps whole.
   */
  lapses: readonly { readonly start: number; readonly end: number }[] = [],
) {
  const found = new Map<
    string,
    readonly {
      readonly fromOffsetMs: number;
      readonly untilOffsetMs: number;
      /** Forgiven at the speech's edge: stated, but it decides nothing. */
      readonly edge: boolean;
      /** Inside a span no capture worker held the session: the platform lost it (ADR 0973). */
      readonly lapsed: boolean;
    }[]
  >();
  if (!streams.length) return found;
  const segmentIds = [...new Set(streams.map((stream) => stream.segmentId))];
  const segments = await tx
    .select()
    .from(roundSegments)
    .where(
      and(
        eq(roundSegments.roundId, roundId),
        inArray(roundSegments.id, segmentIds),
      ),
    );
  const grants = await tx
    .select()
    .from(roundSpeakingIntervals)
    .where(
      and(
        eq(roundSpeakingIntervals.roundId, roundId),
        inArray(roundSpeakingIntervals.segmentId, segmentIds),
      ),
    );
  const observed = await tx
    .select({
      segmentId: transcriptObservations.segmentId,
      roundParticipantId: transcriptObservations.roundParticipantId,
      start: transcriptObservations.observedFrom,
      end: transcriptObservations.observedUntil,
    })
    .from(transcriptObservations)
    .where(
      and(
        eq(transcriptObservations.roundId, roundId),
        inArray(transcriptObservations.segmentId, segmentIds),
      ),
    );
  const seats = await tx
    .select({ id: roundParticipants.id, kind: actors.kind })
    .from(roundParticipants)
    .innerJoin(actors, eq(actors.id, roundParticipants.actorId))
    .where(eq(roundParticipants.roundId, roundId));
  const grantsOf = groupBy(grants, streamKey);
  const observedOf = groupBy(observed, streamKey);
  for (const stream of streams) {
    const segment = segments.find((row) => row.id === stream.segmentId);
    if (!segment) continue;
    const startMs = segment.startedAt.getTime();
    const speakingEnd = speakingEndMs({
      startedAtMs: segment.startedAt.getTime(),
      endedAtMs: segment.endedAt?.getTime() ?? null,
      durationMs: segment.durationMs,
      returnedMs: segment.returnedMs,
    });
    // A bot's transcript is authored, not captured: it has no gaps (ADR 0122).
    if (
      seats.find((seat) => seat.id === stream.roundParticipantId)?.kind ===
      'bot'
    )
      continue;
    const coverage = rule.coverage(
      grantWindows(grantsOf.get(streamKey(stream)) ?? [], segment).map(
        (grant) => ({
          start: grant.start,
          end: grant.end ?? speakingEnd,
        }),
      ),
    );
    const heard = (observedOf.get(streamKey(stream)) ?? []).map((row) => ({
      start: row.start.getTime(),
      end: row.end.getTime(),
    }));
    const offsets =
      (edge: boolean, lapsed = false) =>
      (gap: { readonly start: number; readonly end: number }) => ({
        fromOffsetMs: Math.max(0, gap.start - startMs),
        untilOffsetMs: Math.max(0, gap.end - startMs),
        edge,
        lapsed,
      });
    found.set(streamKey(stream), [
      ...rule
        .gaps(coverage, heard)
        .flatMap((gap) => rule.lapsed(gap, lapses))
        .map((part) => offsets(false, part.lapsed)(part.gap)),
      ...rule.edges(coverage, heard).map(offsets(true)),
    ]);
  }
  return found;
}
