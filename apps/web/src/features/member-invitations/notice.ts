import { MEMBER_INVITATION_DAYS } from '@daisy/protocol/member-invitation';

/**
 * What the privacy policy says Daisy keeps for a member invitation
 * (LAUNCH-13.7), built from the values the code runs on, so the register
 * test holds the served words to them.
 */
export const invitationNotice = `If you invite someone: the email address you enter, or for a link only a one-way hash of it, the room and seat it was from, and, once they join, that they joined from your invitation. Daisy emails an address you invite once, naming you by your username, and never more than once a day whoever invites it. If someone invited you by email and you have no account, we keep your address only for that invitation; when you join, we keep that you joined from it and clear the address it held.`;

/** How long an invitation and its address are kept. */
export const invitationKept = `An invitation stops working ${MEMBER_INVITATION_DAYS} days after it is sent and is deleted 30 days after that unless it was accepted; an accepted invitation keeps who invited whom, and when.`;

/** The youth rule for invitations (DEC-560). */
export const youthInvitationNotice =
  'A member under 18 can share an invitation link, but Daisy sends no invitation email for them, and the person they invite passes the same age step as anyone.';
