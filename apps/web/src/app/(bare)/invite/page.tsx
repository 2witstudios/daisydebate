import type { Metadata } from 'next';
import { requestIdentity } from '../../../lib/page-reads';
import { requestHeldInvitation } from '../../../features/member-invitations/page-reads';
import { InvitationLanding } from '../../../ui/invitations/invitation-landing';

export const metadata: Metadata = {
  title: 'You are invited to Daisy',
  robots: { index: false, follow: false },
};

/**
 * Where a member's shared link lands, once its token is in this browser's
 * cookie (LAUNCH-13): who invited you, and the way on to sign up.
 */
export default async function InvitePage() {
  const [held, identity] = await Promise.all([
    requestHeldInvitation(),
    requestIdentity(),
  ]);
  return (
    <InvitationLanding
      inviter={held?.inviter ?? null}
      member={identity.state === 'member'}
    />
  );
}
