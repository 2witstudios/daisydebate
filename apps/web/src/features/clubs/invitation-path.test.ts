import { assert, setupRitewayBun, test } from 'riteway/bun';
import { clubInvitationPath, isClubInvitationPath } from './invitation-email';

setupRitewayBun();

test('a club seat invitation’s page is known from its path (LAUNCH-19.9)', () => {
  const club = 'c'.repeat(24);
  const invitation = 'i'.repeat(24);
  assert({
    given: 'an invitation’s page, another club page and a look-alike',
    should: 'know only the invitation’s page',
    actual: [
      isClubInvitationPath(clubInvitationPath(club, invitation)),
      isClubInvitationPath(`/clubs/${club}/seats`),
      isClubInvitationPath(`${clubInvitationPath(club, invitation)}/x`),
    ],
    expected: [true, false, false],
  });
});
