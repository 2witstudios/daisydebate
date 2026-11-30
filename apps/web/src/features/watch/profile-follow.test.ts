import { refuseCapacity } from '@daisy/db/testing';
import { expect } from 'bun:test';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { profileFollowOf } from './profile-follow';

setupRitewayBun();

const input = { followerUserId: 'viewer', username: 'debater' };
const reading = (read: () => Promise<{ following: boolean } | null>) => ({
  readDebaterFollow: read,
});

test('a profile keeps its page when the Follow read is refused (ISSUE-1587)', async () => {
  assert({
    given: 'a Follow read that answers, then one the social lane waited out',
    should: 'show the answer, then no Follow button for this render',
    actual: [
      await profileFollowOf(
        reading(async () => ({ following: true })),
        input,
      ),
      await profileFollowOf(
        reading(() =>
          Promise.reject(refuseCapacity({ lane: 'social', reason: 'expired' })),
        ),
        input,
      ),
    ],
    expected: [{ following: true }, null],
  });
});

test('a Follow read failing for any other reason still fails the page', async () => {
  await expect(
    profileFollowOf(
      reading(() => Promise.reject(new Error('down'))),
      input,
    ),
  ).rejects.toThrow('down');
});
