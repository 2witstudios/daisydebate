import { cookies } from 'next/headers';
import { participantAccess } from '@daisy/auth/authorization';
import { placesLeft } from '@daisy/protocol/member-invitation';
import { requestApp, requestIdentity, requestNow } from '../../lib/page-reads';
import {
  INVITATION_COOKIE,
  invitationLinkDigest,
  isInvitationToken,
} from './link-token';

/** The digest of the link this browser holds, read from its cookie. */
const heldLinkDigest = async (): Promise<string | null> => {
  const token = (await cookies()).get(INVITATION_COOKIE)?.value;
  return isInvitationToken(token) ? invitationLinkDigest(token) : null;
};

/** Who invited the holder of this browser's link, while it can be accepted. */
export const requestHeldInvitation = async (): Promise<{
  readonly inviter: string;
} | null> => {
  const linkDigest = await heldLinkDigest();
  return linkDigest === null
    ? null
    : requestApp().database.readLinkInvitation({
        linkDigest,
        at: requestNow(),
      });
};

/** The invitation a waiting account is offered on /beta, or null. */
export const requestInvitationOffer = async () => {
  const { principal } = await requestIdentity();
  if (principal.kind !== 'user') return null;
  return requestApp().database.readInvitationOffer({
    userId: principal.userId,
    linkDigest: await heldLinkDigest(),
    at: requestNow(),
    admitted: participantAccess,
  });
};

/** A member's own invitations and the places they have left (/invitations). */
export const requestOwnInvitations = async () => {
  const { principal } = await requestIdentity();
  if (principal.kind !== 'user') return null;
  const { placesHeld, emailOffered, invitations } =
    await requestApp().database.listMemberInvitations({
      inviterUserId: principal.userId,
      at: requestNow(),
      limit: 50,
    });
  return { placesLeft: placesLeft(placesHeld), emailOffered, invitations };
};

/** Whether this member may send invitation emails (DEC-560); a Room's dialog offers email only then. */
export const requestInvitationEmailOffered = async (): Promise<boolean> => {
  const { principal } = await requestIdentity();
  return principal.kind === 'user'
    ? requestApp().database.memberInvitationEmailOffered(principal.userId)
    : false;
};
