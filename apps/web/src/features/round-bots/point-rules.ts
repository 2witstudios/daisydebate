import type { BotSegmentRecord } from '@daisy/db/bot-publication';
import type { PointRules } from './model/point-part';

/**
 * A claim's rules for its speech's points (BOTI-1), or null when it takes
 * no part: only in a speech, only when the Round's frozen fact
 * (`rounds.bot_interjections`) says bots take points, and only for the
 * speech's owner or a seat the policy lets offer. A seat that takes no part
 * does nothing new.
 */
export const pointRulesOf = (claim: {
  readonly scope: {
    readonly roundId: string;
    readonly roundParticipantId: string;
  };
  readonly segmentType: 'speech' | 'cross_ex';
  readonly record: BotSegmentRecord;
}): PointRules | null => {
  const { record, scope } = claim;
  const { point } = record;
  if (claim.segmentType !== 'speech' || !record.interjections || point === null)
    return null;
  return {
    roundId: scope.roundId,
    sequence: record.sequence,
    self: scope.roundParticipantId,
    role: point.role,
    allies: point.allies,
    seatOrder: point.seatOrder,
    policy: point.policy,
    speechMs: point.speechMs,
    ownLinesEndedAtMs: record.lines
      .filter((line) => line.participantId === scope.roundParticipantId)
      .map((line) => line.endedAtMs),
  };
};
