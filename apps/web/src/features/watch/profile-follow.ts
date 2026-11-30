import { readUnlessRefused } from '../../server/render-read';

type FollowRead = {
  readonly followerUserId: string;
  readonly username: string;
};

/**
 * The Follow button's state on a profile, or null when there is none to show:
 * no one to follow there, or, for this render, a read the database lane
 * refused. A refused side read never fails the profile (ISSUE-1587).
 */
export const profileFollowOf = <Follow>(
  database: {
    readonly readDebaterFollow: (input: FollowRead) => Promise<Follow | null>;
  },
  input: FollowRead,
): Promise<Follow | null> =>
  readUnlessRefused(() => database.readDebaterFollow(input), null);
