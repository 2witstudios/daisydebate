import { tryInstantMs } from '@daisy/clock';
import type { ActiveRoom } from '@daisy/protocol/active-room';
import type { SeatKind } from '@daisy/protocol/seats';
import type { FinishedRound, OwnRecord } from '../profile/read-profile';

/** The Room a member holds (ADR 0070), as Home names it. */
export type HeldRoom = Pick<ActiveRoom, 'id' | 'title' | 'phase' | 'href'>;

/** A Room a host has invited the member to (ADR 0124), still open. */
export type InvitedRoom = {
  readonly roomId: string;
  readonly title: string;
  /** The inviting host's username. */
  readonly inviter: string;
  readonly seat: SeatKind;
};

/** Home's inputs, each a named read-only output of the feature that owns it. */
export type HomeFacts = {
  readonly heldRoom: HeldRoom | null;
  readonly invitation: InvitedRoom | null;
  /** Null when it could not be read: Home then never guesses a newcomer or a result. */
  readonly record: OwnRecord | null;
  /**
   * The username of the member whose invitation admitted them (ADR 0962),
   * until their first Round; null when none did or it could not be read.
   */
  readonly inviter: string | null;
};

/**
 * The one thing a member should do next on Home (LAUNCH-14): go back to
 * the Room they hold; take up a Room they are invited to; read a Round
 * they finished recently; play their first Round; or go to the Lobby.
 */
export type NextStep =
  | { readonly kind: 'room'; readonly room: HeldRoom }
  | { readonly kind: 'invitation'; readonly invitation: InvitedRoom }
  | { readonly kind: 'result'; readonly round: FinishedRound }
  | { readonly kind: 'first-round'; readonly inviter: string | null }
  | { readonly kind: 'lobby' };

/** How long a finished Round leads Home: after a week it is history, not news. */
export const RECENT_RESULT_MS = 7 * 24 * 60 * 60 * 1000;

const recent = (round: FinishedRound, now: string): boolean => {
  const [at, completed] = [tryInstantMs(now), tryInstantMs(round.completedAt)];
  if (at === undefined || completed === undefined) return false;
  const age = at - completed;
  return age >= 0 && age <= RECENT_RESULT_MS;
};

/** Home's next step, from its facts at `now`; total and pure. */
export function nextStep(facts: HomeFacts, now: string): NextStep {
  if (facts.heldRoom) return { kind: 'room', room: facts.heldRoom };
  if (facts.invitation)
    return { kind: 'invitation', invitation: facts.invitation };
  const { record } = facts;
  if (record?.latest && recent(record.latest, now))
    return { kind: 'result', round: record.latest };
  if (record && !record.finishedAny)
    return { kind: 'first-round', inviter: facts.inviter };
  return { kind: 'lobby' };
}
