import type { MemberInvitationStore } from '@daisy/db/stores/member-invitations';
import {
  DAY_MS,
  retentionAfter,
  type RetentionTarget,
} from '../../server/retention-target';

/** LAUNCH-13: an invitation nobody accepted goes 30 days after it expires. */
export const memberInvitationRetentionTarget = (
  database: Pick<MemberInvitationStore, 'purgeLapsedMemberInvitations'>,
): RetentionTarget =>
  retentionAfter('member_invitations', 30 * DAY_MS, (batch) =>
    database.purgeLapsedMemberInvitations(batch),
  );
