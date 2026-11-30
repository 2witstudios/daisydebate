import type { MemberInvitationStore } from '@daisy/db/stores/member-invitations';
import { participantAccess } from '@daisy/auth/authorization';
import { isAppError } from '@daisy/errors';
import {
  arrivalOf,
  type AcceptanceRefusal,
  type InvitationArrival,
  type InvitationRefusal,
  type InvitationRoom,
  type MemberInvitationCommand,
} from '@daisy/protocol/member-invitation';
import {
  invitationLinkDigest,
  invitationLinkPath,
  newInvitationToken,
} from './link-token';

type Store = Pick<
  MemberInvitationStore,
  | 'createMemberInvitation'
  | 'withdrawMemberInvitation'
  | 'acceptMemberInvitation'
>;
type Clock = { readonly now: () => string };

/** A member's invitation budget per hour, beside the allowance (LAUNCH-13). */
export const memberInvitationLimit = {
  rule: { windowSeconds: 3_600, max: 30 },
} as const;

/** Where an accepted invitee lands. */
export const arrivalHref = (arrival: InvitationArrival): string =>
  arrival.kind === 'room'
    ? `/rooms/${encodeURIComponent(arrival.roomId)}`
    : `/profile/${encodeURIComponent(arrival.username)}`;

/**
 * A member sends one invitation (LAUNCH-13.1). A link's token is drawn here
 * and handed back once, to the inviter who shares it; only its digest is
 * stored.
 */
export async function createMemberInvitation(
  deps: {
    readonly store: Store;
    readonly nextId: () => string;
    readonly clock: Clock;
    readonly newToken?: () => string;
  },
  caller: { readonly userId: string },
  command: MemberInvitationCommand,
): Promise<
  | {
      readonly kind: 'created';
      readonly invitationId: string;
      /** The link to share, for a link invitation; shown once. */
      readonly linkPath: string | null;
    }
  | { readonly kind: 'refused'; readonly reason: InvitationRefusal }
> {
  const token =
    command.channel === 'link' ? (deps.newToken ?? newInvitationToken)() : null;
  const created = await deps.store.createMemberInvitation({
    inviterUserId: caller.userId,
    command,
    linkDigest: token === null ? null : invitationLinkDigest(token),
    at: deps.clock.now(),
    nextId: deps.nextId,
    admitted: participantAccess,
  });
  return created.kind === 'created'
    ? {
        kind: 'created',
        invitationId: created.invitationId,
        linkPath: token === null ? null : invitationLinkPath(token),
      }
    : created;
}

export const withdrawMemberInvitation = (
  deps: { readonly store: Store },
  caller: { readonly userId: string },
  invitationId: string,
) =>
  deps.store.withdrawMemberInvitation({
    inviterUserId: caller.userId,
    invitationId,
  });

/** The inviter's Room invitation for the newcomer's seat: ADR 0124's own operation. */
export type IssueRoomInvitation = (
  inviter: { readonly userId: string; readonly actorId: string },
  input: {
    readonly roomId: string;
    readonly username: string;
    readonly seat: InvitationRoom['seat'];
  },
) => Promise<unknown>;

/**
 * The invitee accepts (LAUNCH-13.3, LAUNCH-13.4). Once their admission has
 * committed, an invitation from a Room hands over to ADR 0124: the inviter's
 * Room invitation for the chosen seat, with every Room, lobby-age and youth
 * rule it already keeps. A refusal there (the Room started, the seat is
 * taken) lands the newcomer on the inviter's profile instead, never on an
 * empty home.
 */
export async function acceptMemberInvitation(
  deps: {
    readonly store: Store;
    readonly nextId: () => string;
    readonly clock: Clock;
    readonly issueRoomInvitation: IssueRoomInvitation;
    /** A hand-off that failed for any reason other than a Room refusal, for the scrubbed reporter. */
    readonly handoffFailed?: (error: unknown) => void;
  },
  caller: { readonly userId: string },
  input: { readonly invitationId: string; readonly linkDigest: string | null },
): Promise<
  | { readonly kind: 'accepted'; readonly href: string }
  | { readonly kind: 'refused'; readonly reason: AcceptanceRefusal }
> {
  const accepted = await deps.store.acceptMemberInvitation({
    userId: caller.userId,
    invitationId: input.invitationId,
    linkDigest: input.linkDigest,
    at: deps.clock.now(),
    nextId: deps.nextId,
    admitted: participantAccess,
  });
  if (accepted.kind === 'refused') return accepted;
  let issued = false;
  if (accepted.room !== null && accepted.invitee.username !== '') {
    try {
      await deps.issueRoomInvitation(
        { userId: accepted.inviter.userId, actorId: accepted.inviter.actorId },
        {
          roomId: accepted.room.roomId,
          username: accepted.invitee.username,
          seat: accepted.room.seat,
        },
      );
      issued = true;
    } catch (error) {
      // The admission has committed, so the newcomer always arrives: a Room
      // refusal is an answer, and anything else is reported, never rethrown.
      if (!isAppError(error)) deps.handoffFailed?.(error);
    }
  }
  return {
    kind: 'accepted',
    href: arrivalHref(
      arrivalOf({
        room: accepted.room,
        roomInvitationIssued: issued,
        inviterUsername: accepted.inviter.username,
      }),
    ),
  };
}
