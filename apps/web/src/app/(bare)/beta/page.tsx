import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { readOnboardingEntry } from '../../../features/access/auth-entry';
import {
  betaHref,
  onboardingHref,
  type SearchParams,
} from '../../../features/access/decision';
import { BetaWaiting } from '../../../ui/beta/beta-waiting';
import { requestInvitationOffer } from '../../../features/member-invitations/page-reads';
import { acceptInvitationAction } from './actions';
import { clubsReleased } from '../../../features/clubs/release';
import { isClubInvitationPath } from '../../../features/clubs/invitation-email';
import { INVITATION_ENDED } from '../../../features/member-invitations/accept-form';

export const metadata: Metadata = {
  title: "You're on the beta list",
  robots: { index: false, follow: false },
};

/**
 * Where an account waits for beta access (ADR 0075), and where a member's
 * invitation to it is accepted (LAUNCH-13.3). Anyone else goes on:
 * a visitor signs in, an account without a username claims one, and an
 * approved member continues to the destination it was sent here from.
 */
export default async function BetaPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const { destination, identity } = await readOnboardingEntry(
    searchParams,
    betaHref,
  );
  if (identity.state === 'provisional') redirect(onboardingHref(destination));
  if (identity.state === 'member') redirect(destination);
  const params = await searchParams;
  const invitation =
    identity.reason === 'pending' ? await requestInvitationOffer() : null;
  return (
    <BetaWaiting
      username={identity.username}
      reason={identity.reason}
      invitation={invitation}
      acceptAction={acceptInvitationAction}
      destination={destination}
      clubInvitation={
        identity.reason === 'pending' && isClubInvitationPath(destination)
          ? destination
          : null
      }
      invitationEnded={
        identity.reason === 'pending' &&
        invitation === null &&
        params.invitation === INVITATION_ENDED
      }
      ageHref={onboardingHref('/beta')}
      signOutFailed={params.signOut === 'failed'}
      clubs={identity.reason === 'pending' && (await clubsReleased())}
    />
  );
}
