import {
  and,
  eq,
  inArray,
  isNotNull,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from 'drizzle-orm';
import type { BotPublicationScope } from './bot-publication-context';
import { roundSegments } from './schema/round-segments';
import { transcriptObservations } from './schema/transcript-segments';
import { utterances } from './schema/utterances';
import type { Tx } from './tx';

/**
 * The hearing and capture each time audio against PostgreSQL on their own
 * calibration: a line may sit this far from the instant and still hold it.
 */
const CLOCK_SKEW_MS = 100;
/**
 * An authored line ends when its audio does, with no closing pause, on its
 * publisher's clock; the hearing names the instant a subscriber received
 * the last of it, later by the media hop. Its end is allowed this much.
 */
const AUTHORED_END_ALLOWANCE_MS = 500;

/**
 * Whether the line holding what a peer said at `at` is in the transcript, as
 * a line a bot's answer may build on (`readOrderedRoundUtterances` 'spoken').
 * That line covers the instant: a person's captured clip (the segment's
 * start plus the clip's offset, for its length), or a bot peer's authored
 * line, closed (its audio start, for its length). Covering, not merely
 * ending after: a clip's length includes the pause that ended it, so the
 * clip before a peer's last words can end after an instant inside them, but
 * it cannot start before and end after it. A bot answers a peer's words only
 * once they are in the transcript; it reads them, and never writes or
 * transcribes them.
 */
async function peerLineCovers(
  tx: Tx,
  scope: Pick<BotPublicationScope, 'roundId' | 'segmentId'>,
  peers: readonly string[],
  at: Date,
  since: Date,
): Promise<boolean> {
  if (peers.length === 0) return false;
  const instant = sql`${at.toISOString()}::timestamptz`;
  const first = sql`${since.toISOString()}::timestamptz`;
  const skew = sql`${CLOCK_SKEW_MS} * interval '1 millisecond'`;
  /**
   * A stretch from `start` lasting `durationMs` that holds the instant, or
   * any of the run of sounds from `since` that the instant closes.
   */
  const covers = (start: SQL, durationMs: AnyColumn, endAllowanceMs: number) =>
    sql`${start} <= ${instant} + ${skew} and ${start} + (${durationMs} + ${endAllowanceMs}) * interval '1 millisecond' >= ${first}`;
  // A bot peer's phrase still on air at the instant has not been written as
  // said yet: the line before it, closed, must not stand in for its words.
  const [onAir] = await tx
    .select({ id: utterances.id })
    .from(utterances)
    .where(
      and(
        eq(utterances.roundId, scope.roundId),
        eq(utterances.segmentId, scope.segmentId),
        inArray(utterances.roundParticipantId, [...peers]),
        isNotNull(utterances.botPhraseId),
        eq(utterances.complete, false),
        sql`${utterances.createdAt} <= ${instant} + ${skew}`,
      ),
    )
    .limit(1);
  if (onAir) return false;
  const [line] = await tx
    .select({ id: utterances.id })
    .from(utterances)
    .innerJoin(
      roundSegments,
      and(
        eq(roundSegments.id, utterances.segmentId),
        eq(roundSegments.roundId, utterances.roundId),
      ),
    )
    .where(
      and(
        eq(utterances.roundId, scope.roundId),
        eq(utterances.segmentId, scope.segmentId),
        inArray(utterances.roundParticipantId, [...peers]),
        or(
          and(
            isNotNull(utterances.captureTrackId),
            covers(
              sql`${roundSegments.startedAt} + ${utterances.captureStartOffsetMs} * interval '1 millisecond'`,
              utterances.captureDurationMs,
              CLOCK_SKEW_MS,
            ),
          ),
          // An authored line is dated at its audio start, and is history once closed.
          and(
            isNotNull(utterances.botPhraseId),
            eq(utterances.complete, true),
            covers(
              sql`${utterances.createdAt}`,
              utterances.botDurationMs,
              AUTHORED_END_ALLOWANCE_MS,
            ),
          ),
        ),
      ),
    )
    .limit(1);
  return line !== undefined;
}

/** What capture has made of a peer's sound at an instant. */
type PeerWords = 'line' | 'none' | 'pending';

/**
 * What capture has made of what a peer said at `at`: `line` once the line
 * holding it is in the transcript (`peerLineCovers`); `none` once capture
 * has heard that stretch of the peer's audio through and written no line
 * for it, so it held no words (a cough, a breath); `pending` until one or
 * the other. The heard stretch must hold the instant with the clocks'
 * allowance to spare, so the stretch before a sound, which ends where the
 * sound's own begins, never stands in for it.
 *
 * `since` is where a run of brief sounds began that the instant closes (a
 * cough, then "yes"): the line of any of them answers for the run, and the
 * run held no words once capture has heard its last sound through with no
 * line for any.
 *
 * Capture writes a clip's line before it records the clip as heard, so the
 * heard stretch is read first: a line read after it cannot be missed.
 */
export async function peerWordsAt(
  tx: Tx,
  scope: Pick<BotPublicationScope, 'roundId' | 'segmentId'>,
  peers: readonly string[],
  at: Date,
  since: Date = at,
): Promise<PeerWords> {
  if (peers.length === 0) return 'pending';
  const within = sql`${at.toISOString()}::timestamptz + ${CLOCK_SKEW_MS} * interval '1 millisecond'`;
  const [heard] = await tx
    .select({ id: transcriptObservations.id })
    .from(transcriptObservations)
    .where(
      and(
        eq(transcriptObservations.segmentId, scope.segmentId),
        inArray(transcriptObservations.roundParticipantId, [...peers]),
        eq(transcriptObservations.roundId, scope.roundId),
        sql`${transcriptObservations.observedFrom} <= ${within}`,
        sql`${transcriptObservations.observedUntil} >= ${within}`,
      ),
    )
    .limit(1);
  if (await peerLineCovers(tx, scope, peers, at, since)) return 'line';
  return heard ? 'none' : 'pending';
}
