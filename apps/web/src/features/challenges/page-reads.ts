import { requestApp, requestIdentity } from '../../lib/page-reads';
import { readUnlessRefused } from '../../server/render-read';

/**
 * The modes this member may challenge `username` in from their profile; none
 * for this render when the read is refused, rather than failing the profile
 * (ISSUE-1587).
 */
export const requestProfileChallengeModes = async (username: string) => {
  const identity = await requestIdentity();
  return identity.state === 'member'
    ? readUnlessRefused(
        () =>
          requestApp().database.readProfileChallengeModes(
            identity.principal.userId,
            username,
          ),
        [],
      )
    : [];
};
