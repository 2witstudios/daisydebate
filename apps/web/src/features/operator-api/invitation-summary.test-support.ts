import type { MemberInvitationSummary } from '@daisy/protocol/member-invitation';

/** No invitations yet: every count zero. */
export const emptyInvitationSummary: MemberInvitationSummary = {
  windowDays: 30,
  recent: { sent: 0, accepted: 0, reachedFirstRound: 0 },
  allTime: { accepted: 0, reachedFirstRound: 0 },
};
