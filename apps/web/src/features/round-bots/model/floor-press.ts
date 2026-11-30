import { isAppError } from '@daisy/errors';
import type { RoundCommandEnvelope } from '@daisy/protocol/round-command';

/**
 * The interjection commands a bot seat presses (BOTI-1), as its own
 * participant, naming the segment it means. Each press carries a fresh
 * command id: whether to press is decided from the stored Round each time,
 * never by a derived id deduplicating a repeat (DEC-538).
 */
export type FloorPress =
  /** The opponent offers a point. */
  | { readonly type: 'request_floor' }
  /** The speaker accepts one standing offer. */
  | { readonly type: 'grant_floor'; readonly requesterParticipantId: string }
  /** The speaker declines every standing offer. */
  | { readonly type: 'decline_requests' }
  /** The holder ends its own point once its question is said. */
  | { readonly type: 'end_interjection' };

/** The envelope a press is sent as, against the Round version it was decided on. */
export const pressEnvelope = (
  press: FloorPress,
  at: {
    readonly participantId: string;
    readonly sequence: number;
    readonly expectedVersion: number;
    readonly commandId: string;
  },
): RoundCommandEnvelope => {
  const named = { participantId: at.participantId, sequence: at.sequence };
  const command = ((): RoundCommandEnvelope['command'] => {
    switch (press.type) {
      case 'request_floor':
        return { type: 'request_floor', ...named, kind: 'poi' };
      case 'grant_floor':
        return {
          type: 'grant_floor',
          ...named,
          requesterParticipantId: press.requesterParticipantId,
        };
      case 'decline_requests':
      case 'end_interjection':
        return { type: press.type, ...named };
    }
  })();
  return {
    version: 1,
    commandId: at.commandId,
    expectedVersion: at.expectedVersion,
    command,
  };
};

/**
 * What a press's answer means. `committed`: the Round took it. `refused`: it
 * said no (a conflict, a stale segment or version, no authority), which is
 * final for that decision and never retried. `unknown`: no answer arrived;
 * the press is never resent blindly, and the next read of the stored Round
 * decides again.
 */
export type PressOutcome = 'committed' | 'refused' | 'unknown';

export const pressOutcomeOf = (
  answer:
    { readonly ok: true } | { readonly ok: false; readonly error: unknown },
): PressOutcome => {
  if (answer.ok) return 'committed';
  const { error } = answer;
  return isAppError(error) &&
    (error.code === 'CONFLICT' ||
      error.code === 'AUTHORIZATION' ||
      error.code === 'VALIDATION')
    ? 'refused'
    : 'unknown';
};
