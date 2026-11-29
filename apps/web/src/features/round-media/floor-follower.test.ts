import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createFloorFollower } from './floor-follower';
setupRitewayBun();

const follower = () => {
  const passes: string[] = [];
  const pending: ReturnType<typeof Promise.withResolvers<void>>[] = [];
  const lines: { event: string; fields: Record<string, unknown> }[] = [];
  let stopped = false;
  const follow = createFloorFollower({
    floorMoved: (roundId) => {
      passes.push(roundId);
      const pass = Promise.withResolvers<void>();
      pending.push(pass);
      return pass.promise;
    },
    logger: {
      log: (event: string, fields: Record<string, unknown>) =>
        void lines.push({ event, fields }),
    },
    stopped: () => stopped,
  });
  return { follow, passes, pending, lines, stop: () => (stopped = true) };
};

test('shutdown waits for a floor pass a commit started, and nothing starts after it', async () => {
  const { follow, passes, pending, stop } = follower();
  follow.follow('round');
  await Promise.resolve();
  let settled = false;
  stop();
  const settling = follow.settled().then(() => {
    settled = true;
  });
  follow.follow('later');
  await Promise.resolve();
  const whilePassing = settled;
  pending[0]!.resolve();
  await settling;
  assert({
    given: 'a commit’s floor pass in flight as media stops, and a commit after',
    should:
      'settle only once that pass has ended, and start no pass for the later one',
    actual: [whilePassing, settled, passes],
    expected: [false, true, ['round']],
  });
});

test('a floor request that fails is logged with its cause and nothing else', async () => {
  const { follow, pending, lines } = follower();
  follow.follow('round');
  await Promise.resolve();
  pending[0]!.reject(new Error('secret detail'));
  await follow.settled();
  assert({
    given: 'a commit whose floor request fails',
    should:
      'log round.media.floor_request_failed with the Round and a classified cause, never the raw error',
    actual: lines,
    expected: [
      {
        event: 'round.media.floor_request_failed',
        fields: { roundId: 'round', cause: 'internal' },
      },
    ],
  });
});
