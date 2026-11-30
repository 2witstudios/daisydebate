import { requestApp, requestIdentity } from '../../lib/page-reads';
import { profileChallengeModesOf } from './profile-challenge-modes';

/** The modes this member may challenge `username` in from their profile. */
export const requestProfileChallengeModes = async (username: string) => {
  const identity = await requestIdentity();
  return identity.state === 'member'
    ? profileChallengeModesOf(
        requestApp().database,
        identity.principal.userId,
        username,
      )
    : [];
};
