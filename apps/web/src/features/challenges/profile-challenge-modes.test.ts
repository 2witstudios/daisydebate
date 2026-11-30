import { refuseCapacity } from '@daisy/db/testing';
import { expect } from 'bun:test';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { profileChallengeModesOf } from './profile-challenge-modes';

setupRitewayBun();

const reading = (read: () => Promise<readonly string[]>) => ({
  readProfileChallengeModes: read,
});

test('a profile keeps its page when the challenge-modes read is refused (ISSUE-1587)', async () => {
  assert({
    given: 'a modes read that answers, then one the browse lane waited out',
    should: 'offer those modes, then none for this render',
    actual: [
      await profileChallengeModesOf(
        reading(async () => ['ranked']),
        'viewer',
        'debater',
      ),
      await profileChallengeModesOf(
        reading(() =>
          Promise.reject(refuseCapacity({ lane: 'browse', reason: 'expired' })),
        ),
        'viewer',
        'debater',
      ),
    ],
    expected: [['ranked'], []],
  });
});

test('a challenge-modes read failing for any other reason still fails the page', async () => {
  await expect(
    profileChallengeModesOf(
      reading(() => Promise.reject(new Error('down'))),
      'viewer',
      'debater',
    ),
  ).rejects.toThrow('down');
});
