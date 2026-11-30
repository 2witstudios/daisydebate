import { readUnlessRefused } from '../../server/render-read';

/**
 * The modes a member may challenge `username` in from their profile; none for
 * this render when the database lane refused the read, so a refused side read
 * never fails the profile (ISSUE-1587).
 */
export const profileChallengeModesOf = <Mode>(
  database: {
    readonly readProfileChallengeModes: (
      userId: string,
      username: string,
    ) => Promise<readonly Mode[]>;
  },
  userId: string,
  username: string,
): Promise<readonly Mode[]> =>
  readUnlessRefused(
    () => database.readProfileChallengeModes(userId, username),
    [],
  );
