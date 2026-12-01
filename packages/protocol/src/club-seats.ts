import { instantMs, addMs } from '@daisy/clock/instant';
import { normalizeEmail } from './email';

/**
 * Club seats (ADR 0148): a club's plan pays for `seatCount` Premium seats.
 * A seat is held by one club member; a pending invitation holds a seat until
 * it is accepted, declined, cancelled or expires. These rules are pure and
 * total: the instant is injected, and a refusal leaves the state unchanged.
 */
export const clubSeatBounds = {
  /** The most seats one club plan may carry. */
  maxSeats: 200,
  /** A seat invitation lapses after 14 days. */
  invitationTtlMs: 14 * 24 * 60 * 60 * 1000,
  /** One invitation mails at most this many times, at most once an hour. */
  sendsPerInvitation: 5,
  resendAfterMs: 60 * 60 * 1000,
  /** A club sends at most this many invitation mails a day, plus one per seat. */
  dailyInvitationMails: 20,
} as const;

export type ClubSeat = {
  readonly userId: string;
  readonly assignedAt: string;
};
export type SeatInvitation = {
  readonly id: string;
  /** Normalised; compared case-insensitively. */
  readonly email: string;
  readonly createdAt: string;
  readonly expiresAt: string;
};
/** The pending invitations (live or lapsed) and the held seats of one club. */
export type ClubSeating = {
  readonly seatCount: number;
  readonly seats: readonly ClubSeat[];
  readonly invitations: readonly SeatInvitation[];
};

/** A club member who may receive a seat, with the facts the rules need. */
type SeatMember = {
  readonly kind: 'member';
  readonly userId: string;
  /** An active member of this club. */
  readonly isMember: boolean;
  /** Holds a seat in another club: one seat per account. */
  readonly seatedElsewhere: boolean;
};
type SeatInvitee = {
  readonly kind: 'invite';
  readonly invitationId: string;
  readonly email: string;
};

export type ClubSeatingCommand =
  | {
      readonly kind: 'invite';
      readonly invitationId: string;
      readonly email: string;
    }
  | {
      readonly kind: 'accept';
      readonly invitationId: string;
      readonly userId: string;
      readonly seatedElsewhere: boolean;
    }
  | { readonly kind: 'decline' | 'cancel'; readonly invitationId: string }
  | { readonly kind: 'assign'; readonly target: SeatMember }
  | {
      readonly kind: 'move';
      readonly fromUserId: string;
      readonly to: SeatMember | SeatInvitee;
    }
  | { readonly kind: 'remove'; readonly userId: string }
  | {
      readonly kind: 'change-seat-count';
      readonly seatCount: number;
      /** Exactly the seats and invitations to give up when cutting below seats used. */
      readonly release: {
        readonly seats: readonly string[];
        readonly invitations: readonly string[];
      };
    };

export type ClubSeatingRefusal =
  | 'no-free-seat'
  | 'already-invited'
  | 'invitation-not-found'
  | 'invitation-expired'
  | 'already-seated'
  | 'seated-elsewhere'
  | 'not-a-member'
  | 'not-seated'
  | 'seat-count-out-of-range'
  | 'choose-released-seats'
  | 'unexpected-release'
  /** The manager owns the club and cannot leave it; they free their seat as manager. */
  | 'manager-cannot-leave'
  /**
   * A waiting account's seat would not let it in (ADR 0977): the club has let
   * in as many members as the seats it pays for. The invitation stays open.
   */
  | 'seat-admissions-spent'
  /** A waiting account's seat would not let it in yet: the club's plan is not paid. */
  | 'seat-not-paid-yet'
  /** A waiting account's seat cannot let it in by the gate's own rule. */
  | 'seat-cannot-admit'
  // Decided where the plan and mail are read, not by these pure rules:
  /** The club has no paid plan that grants access now. */
  | 'no-active-plan'
  /** This invitation was sent within the hour, or its mail is still waiting. */
  | 'resend-too-soon'
  /** This invitation, or this club today, has sent as many invitations as allowed. */
  | 'invitation-mail-limit';

export type ClubSeatingDecision =
  | { readonly kind: 'changed'; readonly state: ClubSeating }
  | { readonly kind: 'refused'; readonly reason: ClubSeatingRefusal };

const refuse = (reason: ClubSeatingRefusal): ClubSeatingDecision => ({
  kind: 'refused',
  reason,
});
const changed = (state: ClubSeating): ClubSeatingDecision => ({
  kind: 'changed',
  state,
});

const isLive = (invitation: SeatInvitation, now: string) =>
  instantMs(now) < instantMs(invitation.expiresAt);

/** Invitations that still hold a seat at this instant. */
export const liveInvitations = (state: ClubSeating, now: string) =>
  state.invitations.filter((invitation) => isLive(invitation, now));

/** Seats held plus live invitations: what the seat count must cover. */
export const seatsUsed = (state: ClubSeating, now: string) =>
  state.seats.length + liveInvitations(state, now).length;

/** The lowest seat count reachable without releasing anyone (never below one). */
export const lowestSeatCount = (state: ClubSeating, now: string) =>
  Math.max(1, seatsUsed(state, now));

const holds = (state: ClubSeating, userId: string) =>
  state.seats.some((seat) => seat.userId === userId);
const hasFreeSeat = (state: ClubSeating, now: string) =>
  seatsUsed(state, now) < state.seatCount;
const withoutInvitation = (state: ClubSeating, id: string): ClubSeating => ({
  ...state,
  invitations: state.invitations.filter((invitation) => invitation.id !== id),
});
const withoutSeat = (state: ClubSeating, userId: string): ClubSeating => ({
  ...state,
  seats: state.seats.filter((seat) => seat.userId !== userId),
});

function assign(
  state: ClubSeating,
  target: SeatMember,
  now: string,
): ClubSeatingDecision {
  if (!target.isMember) return refuse('not-a-member');
  if (holds(state, target.userId)) return refuse('already-seated');
  if (target.seatedElsewhere) return refuse('seated-elsewhere');
  if (!hasFreeSeat(state, now)) return refuse('no-free-seat');
  return changed({
    ...state,
    seats: [...state.seats, { userId: target.userId, assignedAt: now }],
  });
}

function invite(
  state: ClubSeating,
  invitationId: string,
  address: string,
  now: string,
): ClubSeatingDecision {
  const email = normalizeEmail(address);
  if (
    liveInvitations(state, now).some(
      (invitation) => normalizeEmail(invitation.email) === email,
    )
  )
    return refuse('already-invited');
  if (!hasFreeSeat(state, now)) return refuse('no-free-seat');
  const expiresAt = addMs(now, clubSeatBounds.invitationTtlMs);
  return changed({
    ...state,
    invitations: [
      ...state.invitations,
      { id: invitationId, email, createdAt: now, expiresAt },
    ],
  });
}

function accept(
  state: ClubSeating,
  command: Extract<ClubSeatingCommand, { kind: 'accept' }>,
  now: string,
): ClubSeatingDecision {
  const invitation = state.invitations.find(
    (candidate) => candidate.id === command.invitationId,
  );
  if (!invitation) return refuse('invitation-not-found');
  if (!isLive(invitation, now)) return refuse('invitation-expired');
  if (holds(state, command.userId)) return refuse('already-seated');
  if (command.seatedElsewhere) return refuse('seated-elsewhere');
  // The invitation held this seat, so converting it never needs a free one.
  const next = withoutInvitation(state, invitation.id);
  return changed({
    ...next,
    seats: [...next.seats, { userId: command.userId, assignedAt: now }],
  });
}

function move(
  state: ClubSeating,
  command: Extract<ClubSeatingCommand, { kind: 'move' }>,
  now: string,
): ClubSeatingDecision {
  if (!holds(state, command.fromUserId)) return refuse('not-seated');
  const freed = withoutSeat(state, command.fromUserId);
  const to = command.to;
  switch (to.kind) {
    case 'member':
      return to.userId === command.fromUserId
        ? refuse('already-seated')
        : assign(freed, to, now);
    case 'invite':
      return invite(freed, to.invitationId, to.email, now);
  }
}

const distinct = (values: readonly string[]) =>
  new Set(values).size === values.length;

function changeSeatCount(
  state: ClubSeating,
  command: Extract<ClubSeatingCommand, { kind: 'change-seat-count' }>,
  now: string,
): ClubSeatingDecision {
  const { seatCount, release } = command;
  if (
    !Number.isInteger(seatCount) ||
    seatCount < 1 ||
    seatCount > clubSeatBounds.maxSeats
  )
    return refuse('seat-count-out-of-range');
  const used = seatsUsed(state, now);
  const named = release.seats.length + release.invitations.length;
  if (seatCount >= used)
    return named === 0
      ? changed({ ...state, seatCount })
      : refuse('unexpected-release');
  const live = liveInvitations(state, now);
  const valid =
    distinct(release.seats) &&
    distinct(release.invitations) &&
    release.seats.every((userId) => holds(state, userId)) &&
    release.invitations.every((id) => live.some((i) => i.id === id)) &&
    named === used - seatCount;
  if (!valid) return refuse('choose-released-seats');
  return changed({
    seatCount,
    seats: state.seats.filter((seat) => !release.seats.includes(seat.userId)),
    invitations: state.invitations.filter(
      (invitation) => !release.invitations.includes(invitation.id),
    ),
  });
}

/**
 * A seat holder leaves the club (LAUNCH-19.12): their seat is freed as a
 * removal frees it (Premium to the end of the UTC day), and the caller ends
 * their membership with it. The manager owns the club and cannot leave it.
 */
export function decideClubLeave(
  state: ClubSeating,
  leaver: { readonly userId: string; readonly managerUserId: string },
  now: string,
): ClubSeatingDecision {
  return leaver.userId === leaver.managerUserId
    ? { kind: 'refused', reason: 'manager-cannot-leave' }
    : decideClubSeating(state, { kind: 'remove', userId: leaver.userId }, now);
}

/** Decide one seat command against the club's current seating. */
export function decideClubSeating(
  state: ClubSeating,
  command: ClubSeatingCommand,
  now: string,
): ClubSeatingDecision {
  switch (command.kind) {
    case 'invite':
      return invite(state, command.invitationId, command.email, now);
    case 'accept':
      return accept(state, command, now);
    case 'decline':
    case 'cancel':
      return state.invitations.some((i) => i.id === command.invitationId)
        ? changed(withoutInvitation(state, command.invitationId))
        : refuse('invitation-not-found');
    case 'assign':
      return assign(state, command.target, now);
    case 'move':
      return move(state, command, now);
    case 'remove':
      return holds(state, command.userId)
        ? changed(withoutSeat(state, command.userId))
        : refuse('not-seated');
    case 'change-seat-count':
      return changeSeatCount(state, command, now);
  }
}

/**
 * The seats the paid seat count funds: all of them normally; if the count
 * was cut below the seats held outside Daisy, the earliest assigned keep
 * Premium (ties by account id) until the club releases someone.
 */
export function fundedSeats(
  seats: readonly ClubSeat[],
  seatCount: number,
): readonly ClubSeat[] {
  return [...seats]
    .sort(
      (a, b) =>
        instantMs(a.assignedAt) - instantMs(b.assignedAt) ||
        (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0),
    )
    .slice(0, Math.max(0, seatCount));
}

/** Durable mail counts, read under the Club fence. Recent includes owed sends. */
export type ClubInvitationMailFacts = {
  readonly daily: number;
  readonly invitation: {
    readonly total: number;
    readonly recentOrOwed: number;
  } | null;
};

/** One quota rule for new invitations, moves to an invite and resends (ADR 0148). */
export function clubInvitationMailRefusal(
  facts: ClubInvitationMailFacts,
  seatCount: number,
): 'invitation-mail-limit' | 'resend-too-soon' | null {
  if (
    facts.daily >= clubSeatBounds.dailyInvitationMails + seatCount ||
    (facts.invitation !== null &&
      facts.invitation.total >= clubSeatBounds.sendsPerInvitation)
  )
    return 'invitation-mail-limit';
  return facts.invitation !== null && facts.invitation.recentOrOwed > 0
    ? 'resend-too-soon'
    : null;
}

/**
 * When a removed seat's Premium ends (point guard, Delivery 5111): the end of
 * that UTC day. The store never extends a grant that already ended earlier.
 */
export const removedSeatPremiumEndsAt = (now: Date) =>
  new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  );
