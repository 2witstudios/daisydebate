import { isInstantBefore } from '@daisy/clock/instant';
import { z } from 'zod';
import { canBeAdmittedByClaim } from './beta-access';
import { normalizeEmail } from './email';
import { idSchema } from './primitives';
import { type SeatKind } from './seats';

/**
 * A member invitation (LAUNCH-13): one member's offer to bring one person
 * into Daisy through the invite gate. It is sent by email, bound to that
 * address, or as a one-person link that the first account to accept spends.
 * It is not an operator's beta preapproval (ADR 0075) and not a Room
 * invitation (ADR 0124); it admits only through the gate's own transition.
 */
export const memberInvitationChannels = ['email', 'link'] as const;
export type MemberInvitationChannel = (typeof memberInvitationChannels)[number];

/**
 * The stored states. `pending` waits for its person; `accepted` admitted
 * them; `withdrawn` is the inviter's; `superseded` means its person joined
 * through another member's invitation. Expiry is not stored: a pending
 * invitation past its time is expired by `memberInvitationStatus`.
 */
export const memberInvitationStates = [
  'pending',
  'accepted',
  'withdrawn',
  'superseded',
] as const;
export type MemberInvitationState = (typeof memberInvitationStates)[number];

/**
 * What the inviter is shown. A superseded invitation never shows as one: its
 * inviter sees it wait and then expire, exactly as when its person joined any
 * other way, so nothing tells them the address they typed now has an account.
 */
export type MemberInvitationStatus =
  'pending' | 'accepted' | 'withdrawn' | 'expired';

/** States the inviter sees as waiting until the expiry: pending, and superseded. */
const looksPending = (state: MemberInvitationState): boolean =>
  state === 'pending' || state === 'superseded';

/**
 * How many invitations a member may hold at once (DEC-559): pending ones,
 * and accepted ones whose person has not yet reached a first Round. A
 * withdrawn or expired invitation gives its place back, and so
 * does one whose person sat in a Round (point guard, 2026-11-30), so a member
 * who brings in real debaters keeps inviting. The one value: change it here
 * and nowhere else.
 */
export const memberInvitationAllowance = 5;

/** How long an invitation waits for its person (DEC-559). */
export const MEMBER_INVITATION_DAYS = 14;
export const MEMBER_INVITATION_TTL_MS = MEMBER_INVITATION_DAYS * 86_400_000;

/** At most one invitation email to one address in this window, whoever sends it. */
export const MEMBER_INVITATION_ADDRESS_WINDOW_MS = 86_400_000;

/** Whether an invitation can still be accepted at `at` (UTC ISO). */
export const isMemberInvitationOpen = (
  invitation: {
    readonly state: MemberInvitationState;
    readonly expiresAt: string;
  },
  at: string,
): boolean =>
  invitation.state === 'pending' && isInstantBefore(at, invitation.expiresAt);

/** The one rule for what an invitation reads as now. */
export const memberInvitationStatus = (
  invitation: {
    readonly state: MemberInvitationState;
    readonly expiresAt: string;
  },
  at: string,
): MemberInvitationStatus => {
  switch (invitation.state) {
    case 'accepted':
    case 'withdrawn':
      return invitation.state;
    case 'pending':
    case 'superseded':
      return isInstantBefore(at, invitation.expiresAt) ? 'pending' : 'expired';
  }
};

/**
 * Whether an invitation still holds one of its inviter's places. A superseded
 * one holds it until its expiry, like a pending one, so the places left
 * reveal nothing either.
 */
export const holdsAllowancePlace = (
  invitation: {
    readonly state: MemberInvitationState;
    readonly expiresAt: string;
    /** Whether its accepted person holds a seat in any Round. */
    readonly reachedFirstRound: boolean;
  },
  at: string,
): boolean =>
  invitation.state === 'accepted'
    ? !invitation.reachedFirstRound
    : looksPending(invitation.state) &&
      isInstantBefore(at, invitation.expiresAt);

/** The address a member types: trimmed, case-insensitive, dots and plus tags kept. */
export const memberInvitationEmailSchema = z
  .string()
  .max(320)
  .transform(normalizeEmail)
  .pipe(z.email());

/** The seat kinds an invitation from a Room can name: a debater's seat, or the judge's. */
export const invitedSeatKinds = [
  'side',
  'speaker',
  'judge',
] as const satisfies readonly SeatKind[];
export type InvitedSeatKind = (typeof invitedSeatKinds)[number];
const invitedSeatSchema = z.enum(invitedSeatKinds);

/** An invitation from a Room the inviter hosts names the Room and a seat kind. */
export const invitationRoomSchema = z.strictObject({
  roomId: idSchema,
  seat: invitedSeatSchema,
});
export type InvitationRoom = {
  readonly roomId: string;
  readonly seat: InvitedSeatKind;
};

export const memberInvitationCommandSchema = z.discriminatedUnion('channel', [
  z.strictObject({
    channel: z.literal('email'),
    email: memberInvitationEmailSchema,
    room: invitationRoomSchema.nullable(),
  }),
  z.strictObject({
    channel: z.literal('link'),
    room: invitationRoomSchema.nullable(),
  }),
]);
export type MemberInvitationCommand = z.infer<
  typeof memberInvitationCommandSchema
>;

/** Why an invitation is refused, each a different answer to the inviter. */
export type InvitationRefusal =
  /** The inviter is not admitted (waiting, revoked, restricted or erased). */
  | 'not-admitted'
  /** Every place of the allowance is held. */
  | 'allowance-spent'
  /** The address is the inviter's own. */
  | 'own-address'
  /**
   * An inviter aged 13 to 17 sends no invitation email from Daisy (DEC-560):
   * they create the link and share it themselves.
   */
  | 'email-needs-adult'
  /** The Room is not one the inviter hosts while it gathers. */
  | 'room-unavailable';

/**
 * Whether a member may send this invitation, over facts read under the
 * inviter's account fence. The answer never depends on whether the address
 * already has an account, so it reveals nothing about anyone else.
 */
export const decideMemberInvitation = (input: {
  readonly inviterAdmitted: boolean;
  /** Whether the inviter's durable age record says adult; no record is not adult. */
  readonly inviterAdult: boolean;
  /** The inviter's invitations that hold a place now (`holdsAllowancePlace`). */
  readonly placesHeld: number;
  readonly inviterEmail: string | null;
  readonly command: MemberInvitationCommand;
  /** Null when the command names no Room; otherwise whether the inviter hosts it while it gathers. */
  readonly hostsRoom: boolean | null;
}):
  | { readonly kind: 'refused'; readonly reason: InvitationRefusal }
  | { readonly kind: 'create' } => {
  if (!input.inviterAdmitted)
    return { kind: 'refused', reason: 'not-admitted' };
  if (input.placesHeld >= memberInvitationAllowance)
    return { kind: 'refused', reason: 'allowance-spent' };
  if (input.command.channel === 'email' && !input.inviterAdult)
    return { kind: 'refused', reason: 'email-needs-adult' };
  if (
    input.command.channel === 'email' &&
    input.inviterEmail !== null &&
    normalizeEmail(input.inviterEmail) === input.command.email
  )
    return { kind: 'refused', reason: 'own-address' };
  if (input.command.room !== null && input.hostsRoom !== true)
    return { kind: 'refused', reason: 'room-unavailable' };
  return { kind: 'create' };
};

/** The places a member has left. */
export const placesLeft = (placesHeld: number): number =>
  Math.max(0, memberInvitationAllowance - placesHeld);

/** The account accepting an invitation: the same facts a preapproval claim reads. */
export type InviteeFacts = {
  readonly verified: boolean;
  readonly erased: boolean;
  readonly restricted: boolean;
  readonly state: string | null;
  readonly ageBand: string | null;
  /** The account's verified address, normalized; null without one. */
  readonly verifiedEmail: string | null;
};

/** How an account presents an invitation: the link it holds, or its address. */
export type PresentedInvitation =
  | { readonly kind: 'link'; readonly digestMatches: boolean }
  | { readonly kind: 'email' };

export type AcceptanceRefusal =
  /** The invitation is no longer open: accepted, withdrawn, superseded or expired. */
  | 'closed'
  /** This account is not the invitation's person. */
  | 'not-yours'
  /** The account cannot be admitted by a claim (unverified, restricted, not waiting, under the floor). */
  | 'not-admissible'
  /** The inviter is no longer admitted, so their invitation admits nobody. */
  | 'inviter-not-admitted';

/**
 * Whether this account may accept this invitation now: it must be the
 * invitation's person (holding its link, or verified at its address), be
 * admissible by a claim under the gate's own rule, and the inviter must
 * still be admitted. Decided on facts read under the invitee's account
 * fence and the invitation's row lock.
 */
export const decideInvitationAcceptance = (input: {
  readonly invitation: {
    readonly state: MemberInvitationState;
    readonly expiresAt: string;
    readonly channel: MemberInvitationChannel;
    readonly email: string | null;
  };
  readonly presented: PresentedInvitation;
  readonly invitee: InviteeFacts;
  readonly inviterAdmitted: boolean;
  readonly at: string;
}):
  | { readonly kind: 'refused'; readonly reason: AcceptanceRefusal }
  | { readonly kind: 'accept' } => {
  const { invitation, presented, invitee } = input;
  if (!isMemberInvitationOpen(invitation, input.at))
    return { kind: 'refused', reason: 'closed' };
  const yours =
    invitation.channel === 'link'
      ? presented.kind === 'link' && presented.digestMatches
      : presented.kind === 'email' &&
        invitation.email !== null &&
        invitee.verifiedEmail === invitation.email;
  if (!yours) return { kind: 'refused', reason: 'not-yours' };
  if (!canBeAdmittedByClaim(invitee))
    return { kind: 'refused', reason: 'not-admissible' };
  if (!input.inviterAdmitted)
    return { kind: 'refused', reason: 'inviter-not-admitted' };
  return { kind: 'accept' };
};

/**
 * Where an accepted invitee lands: the inviter's Room, once the inviter's
 * Room invitation for the seat was issued; otherwise the inviter's profile,
 * where Challenge starts a first Round. Never an empty home.
 */
export type InvitationArrival =
  | { readonly kind: 'room'; readonly roomId: string }
  | { readonly kind: 'profile'; readonly username: string };

export const arrivalOf = (input: {
  readonly room: InvitationRoom | null;
  /** Whether the inviter's Room invitation for the seat was issued. */
  readonly roomInvitationIssued: boolean;
  readonly inviterUsername: string;
}): InvitationArrival =>
  input.room !== null && input.roomInvitationIssued
    ? { kind: 'room', roomId: input.room.roomId }
    : { kind: 'profile', username: input.inviterUsername };

/** The owner's counts (LAUNCH-13.6): what was sent, accepted and reached a first Round. */
export const memberInvitationSummarySchema = z.strictObject({
  windowDays: z.literal(30),
  recent: z.strictObject({
    sent: z.number().int().nonnegative(),
    accepted: z.number().int().nonnegative(),
    reachedFirstRound: z.number().int().nonnegative(),
  }),
  allTime: z.strictObject({
    accepted: z.number().int().nonnegative(),
    reachedFirstRound: z.number().int().nonnegative(),
  }),
});
export type MemberInvitationSummary = z.infer<
  typeof memberInvitationSummarySchema
>;
