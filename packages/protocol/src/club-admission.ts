import { canBeAdmittedByClaim } from './beta-access';
import type { ClubSeatingRefusal } from './club-seats';

/**
 * A paid club admits an account through the invite gate (ADR 0974, DEC-568):
 * its waiting manager, and each waiting member who accepts one of its seats.
 * Paying for seats is the signal; starting a club, or inviting to an unpaid
 * one, admits no one. The admission itself is the gate's own transition and
 * writer, under the principal `club:<organisation id>`.
 */
type ClubManagerAdmissionRefusal =
  /** The subject does not manage this club. */
  | 'not-manager'
  /** The club has no current paid period. */
  | 'not-paid'
  /** The account is not waiting at the gate: admitted, paused or erased. */
  | 'not-waiting'
  /** The gate's claim rule refuses it: unverified, restricted, or under the floor. */
  | 'not-admissible';

export type ClubManagerAdmission =
  | { readonly kind: 'admit' }
  | { readonly kind: 'refused'; readonly reason: ClubManagerAdmissionRefusal };

export function decideClubManagerAdmission(input: {
  readonly subjectUserId: string;
  readonly managerUserId: string;
  /** The club plan gives access now: a verified paid period, or its renewal grace. */
  readonly paid: boolean;
  readonly account: {
    readonly verified: boolean;
    readonly erased: boolean;
    readonly restricted: boolean;
    readonly state: string | null;
    readonly ageBand: string | null;
  };
}): ClubManagerAdmission {
  if (input.subjectUserId !== input.managerUserId)
    return { kind: 'refused', reason: 'not-manager' };
  if (input.account.erased || input.account.state !== 'pending')
    return { kind: 'refused', reason: 'not-waiting' };
  if (!input.paid) return { kind: 'refused', reason: 'not-paid' };
  // A club's manager is an adult (ADR 0148 §2); the claim rule holds the rest.
  if (input.account.ageBand !== 'adult' || !canBeAdmittedByClaim(input.account))
    return { kind: 'refused', reason: 'not-admissible' };
  return { kind: 'admit' };
}

/** The account facts every club admission is decided on, read under its fence. */
type AdmissionAccount = Parameters<
  typeof decideClubManagerAdmission
>[0]['account'];

/** Why a seat acceptance admits no one. */
type SeatAdmissionSkip =
  /** Already admitted, paused or erased: the gate is not this seat's to open. */
  | 'not-waiting'
  /** The club has no current paid period, so the seat gives nothing yet. */
  | 'not-paid'
  /** The gate's claim rule refuses it: unverified, restricted, or under the floor. */
  | 'not-admissible'
  /**
   * The club has already let in as many members as the seats it pays for:
   * a freed seat cannot be recycled to open the gate again.
   */
  | 'admissions-spent';

export type SeatAdmission =
  | { readonly kind: 'admit' }
  | { readonly kind: 'skip'; readonly reason: SeatAdmissionSkip };

/**
 * A member accepting a seat of a paid club is admitted with it (LAUNCH-19.9).
 * Unlike the manager, a seat holder may be under 18: the gate's own claim
 * rule, with its age floor, decides who may come in. A club lets in at most
 * as many members, over its life, as the seats it pays for now: removing a
 * seat holder and inviting someone else never opens the gate again for free.
 * A skip for a waiting account refuses the accept (`seatAcceptRefusal`) and
 * leaves the invitation open; an admitted account still takes the seat.
 */
export function decideSeatAdmission(input: {
  readonly paid: boolean;
  readonly account: AdmissionAccount;
  /** The paid seat count now. */
  readonly seatCount: number;
  /** Members this club has already let in through a seat (its manager not counted). */
  readonly admittedBySeats: number;
}): SeatAdmission {
  if (input.account.erased || input.account.state !== 'pending')
    return { kind: 'skip', reason: 'not-waiting' };
  if (!input.paid) return { kind: 'skip', reason: 'not-paid' };
  if (!canBeAdmittedByClaim(input.account))
    return { kind: 'skip', reason: 'not-admissible' };
  if (input.admittedBySeats >= input.seatCount)
    return { kind: 'skip', reason: 'admissions-spent' };
  return { kind: 'admit' };
}

/**
 * Why a waiting account may not take a seat now (ADR 0977): a seat that
 * cannot let its holder in is never taken by someone still waiting, so no
 * one is left seated outside the gate. The invitation stays open, and can be
 * accepted once the club has paid, or bought more seats. Null lets the
 * accept go ahead: the seat admits, or the account is not waiting at all.
 */
export function seatAcceptRefusal(
  admission: SeatAdmission,
): ClubSeatingRefusal | null {
  if (admission.kind === 'admit') return null;
  switch (admission.reason) {
    case 'not-waiting':
      return null;
    case 'not-paid':
      return 'seat-not-paid-yet';
    case 'admissions-spent':
      return 'seat-admissions-spent';
    case 'not-admissible':
      return 'seat-cannot-admit';
  }
}
