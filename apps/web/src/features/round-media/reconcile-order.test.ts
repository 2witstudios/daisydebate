import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createRoundMediaOperations } from './operations';
import { createMediaWorld } from './media-world.test-support';
setupRitewayBun();

/**
 * A judge still holding a microphone and a debater not yet opened, with
 * every media-session read journaled beside the vendor writes.
 */
const floorChange = async () => {
  const world = createMediaWorld();
  const read = world.input.store.readMediaSession;
  world.input.store.readMediaSession = (async (
    ...args: Parameters<typeof read>
  ) => {
    world.journal.push('read');
    return read(...args);
  }) as typeof read;
  const operations = createRoundMediaOperations(world.input);
  const [affirmative, negative, judge] = world.seats;
  await operations.session(world.roundId, affirmative.actorId);
  world.connect(negative.id, { publish: [], subscribe: false, hidden: false });
  world.connect(judge.id, {
    publish: ['microphone'],
    subscribe: true,
    hidden: true,
  });
  world.journal.length = 0;
  const writes = () =>
    world.journal.filter((entry) => entry.startsWith('permissions'));
  return { world, operations, negative, judge, writes };
};

test('reconcile closes every stale microphone before opening one, then idles', async () => {
  const { world, operations, negative, judge, writes } = await floorChange();
  await operations.reconcile(world.roundId);
  const first = writes();
  world.journal.length = 0;
  await operations.reconcile(world.roundId);
  assert({
    given: 'a judge still holding a microphone and a debater not yet opened',
    should:
      'close the judge microphone first, open the debater after, and make no writes once converged',
    actual: [first, world.connected.get(world.identity(judge.id)), writes()],
    expected: [
      [
        `permissions:${world.identity(judge.id)}:-`,
        `permissions:${world.identity(negative.id)}:camera+microphone`,
      ],
      { publish: [], subscribe: true, hidden: true },
      [],
    ],
  });
});

test('reconcile reads the session no more than it must before closing a stale microphone', async () => {
  const { world, operations, writes } = await floorChange();
  await operations.reconcile(world.roundId);
  const close = world.journal.indexOf(writes()[0]!);
  assert({
    given: 'a floor change whose stale microphone must close first (ISSUE-572)',
    should:
      'read the session for cleanup and for the publishers, and not again before the close',
    actual: world.journal.slice(0, close).filter((entry) => entry === 'read')
      .length,
    expected: 2,
  });
});

test('every seat that changes is written in one batch, closes before opens', async () => {
  const { world, operations, negative, judge } = await floorChange();
  const [affirmative] = world.seats;
  world.connect(affirmative.id, {
    publish: [],
    subscribe: false,
    hidden: false,
  });
  const begin = world.input.store.beginMediaMutations;
  const batches: string[][] = [];
  world.input.store.beginMediaMutations = (async (request) => {
    batches.push(
      request.intents.map((intent) =>
        intent.identity === world.identity(judge.id) ? 'judge' : 'debater',
      ),
    );
    return begin(request);
  }) as typeof begin;
  await operations.reconcile(world.roundId);
  assert({
    given: 'a judge microphone to close and two debaters to open',
    should: 'close in one batch, then open both debaters in the next',
    actual: [
      batches,
      world.connected.get(world.identity(negative.id))?.publish,
    ],
    expected: [
      [['judge'], ['debater', 'debater']],
      ['camera', 'microphone'],
    ],
  });
});

test('a pass reads the room and lists its participants at once', async () => {
  const { world } = await floorChange();
  const { roomSid, publicationPermissions } = world.input.media;
  let listing = false;
  let together = false;
  const operations = createRoundMediaOperations({
    ...world.input,
    media: {
      ...world.input.media,
      publicationPermissions: (room: string) => {
        listing = true;
        return publicationPermissions(room);
      },
      roomSid: (room: string) => {
        together = listing;
        return roomSid(room);
      },
    },
  });
  await operations.reconcile(world.roundId);
  assert({
    given: 'a pass over a live room',
    should: 'have started the participant list before the room read',
    actual: together,
    expected: true,
  });
});
