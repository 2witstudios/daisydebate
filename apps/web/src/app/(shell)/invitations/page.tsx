import type { Metadata } from 'next';
import type { SearchParams } from '../../../features/access/decision';
import { requireAccess } from '../../../features/access/page-access';
import { requestOwnInvitations } from '../../../features/member-invitations/page-reads';
import { InvitationsPage } from '../../../ui/invitations/invitations-page';
import { sendInvitationAction, withdrawInvitationAction } from './actions';

export const metadata: Metadata = { title: 'Invite people' };

/** A member's invitations (LAUNCH-13): send one, and see who joined. */
export default async function Invitations({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await requireAccess('/invitations', searchParams);
  const own = await requestOwnInvitations();
  return (
    <InvitationsPage
      placesLeft={own?.placesLeft ?? 0}
      emailOffered={own?.emailOffered ?? false}
      invitations={own?.invitations ?? []}
      inviteAction={sendInvitationAction}
      withdrawAction={withdrawInvitationAction}
    />
  );
}
