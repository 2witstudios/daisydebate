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
      'read the session once for the pass, whose publishers map onto it, and not again before the close',
    actual: world.journal.slice(0, close).filter((entry) => entry === 'read')
      .length,
    expected: 1,
  });
});

test('a pass that closes and then opens reads the session once (FAST-7)', async () => {
  const { world, operations, negative, judge, writes } = await floorChange();
  await operations.reconcile(world.roundId);
  assert({
    given:
      'a floor change that closes a stale microphone and then opens the next seat',
    should:
      'plan both from the pass’s one read, each write checked under the lock (the second read is the caller’s answer)',
    actual: [
      world.journal.filter((entry) => entry === 'read').length,
      writes(),
    ],
    expected: [
      2,
      [
        `permissions:${world.identity(judge.id)}:-`,
        `permissions:${world.identity(negative.id)}:camera+microphone`,
      ],
    ],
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

test('a close the freshest checkpoint contradicts is refused under the lock, before it reaches LiveKit, and the next pass plans afresh (FAST-2)', async () => {
  const world = createMediaWorld();
  const operations = createRoundMediaOperations(world.input);
  const [affirmative, negative] = world.seats;
  await operations.session(world.roundId, affirmative.actorId);
  const open = {
    publish: ['camera', 'microphone'] as ('camera' | 'microphone')[],
    subscribe: true,
    hidden: false,
  };
  world.connect(affirmative.id, open);
  world.connect(negative.id, open);
  // Planned from a checkpoint that withdrew the seat; restored as the close takes its lock.
  world.withdraw(negative.id);
  const begin = world.input.store.beginMediaMutations;
  const refused: unknown[] = [];
  world.input.store.beginMediaMutations = (async (request) => {
    world.readmit(negative.id);
    return begin(request).catch((error: unknown) => {
      refused.push((error as { code?: string }).code);
      throw error;
    });
  }) as typeof begin;
  world.journal.length = 0;
  await operations.reconcile(world.roundId).catch(() => undefined);
  const negativeWrites = () =>
    world.journal.filter((entry) =>
      entry.startsWith(`permissions:${world.identity(negative.id)}`),
    );
  const firstPass = negativeWrites();
  await operations.reconcile(world.roundId);
  assert({
    given:
      'a close planned from an older floor, contradicted by the checkpoint locked at its write',
    should:
      'refuse it with a conflict before any write reaches LiveKit, and leave the seat open on the next pass',
    actual: [
      refused,
      firstPass,
      negativeWrites(),
      world.connected.get(world.identity(negative.id))?.publish,
    ],
    expected: [['CONFLICT'], [], [], ['camera', 'microphone']],
  });
});

test('a pass that only opens reads the session once: no publishers read, no rehydrate and no closing snapshot (FAST-4)', async () => {
  const world = createMediaWorld();
  const read = world.input.store.readMediaSession;
  world.input.store.readMediaSession = (async (
    ...args: Parameters<typeof read>
  ) => {
    world.journal.push('read');
    return read(...args);
  }) as typeof read;
  const operations = createRoundMediaOperations(world.input);
  const [affirmative, negative] = world.seats;
  await operations.session(world.roundId, affirmative.actorId);
  world.connect(negative.id, { publish: [], subscribe: false, hidden: false });
  world.journal.length = 0;
  await operations.reconcile(world.roundId);
  assert({
    given: 'a floor change that only opens a seat',
    should:
      'read the session for the pass only (the second read is the caller’s answer), then write the open',
    actual: [
      world.journal.filter((entry) => entry === 'read').length,
      world.connected.get(world.identity(negative.id))?.publish,
    ],
    expected: [2, ['camera', 'microphone']],
  });
});

test('a pass that asked capture to hold the clock plans its opens from a fresh read', async () => {
  const world = createMediaWorld({ status: 'active', countdownLeftMs: 500 });
  const read = world.input.store.readMediaSession;
  world.input.store.readMediaSession = (async (
    ...args: Parameters<typeof read>
  ) => {
    world.journal.push('read');
    return read(...args);
  }) as typeof read;
  const gates: string[] = [];
  const operations = createRoundMediaOperations({
    ...world.input,
    awaitCapture: async (roundId) => {
      world.journal.push('gate');
      gates.push(roundId);
    },
  });
  const [affirmative, negative] = world.seats;
  await operations.session(world.roundId, affirmative.actorId);
  world.connect(negative.id, { publish: [], subscribe: false, hidden: false });
  world.journal.length = 0;
  await operations.reconcile(world.roundId);
  const gate = world.journal.indexOf('gate');
  const after = (match: (entry: string) => boolean) =>
    world.journal.findIndex((entry, index) => index > gate && match(entry));
  const reread = after((entry) => entry === 'read');
  const open = after((entry) => entry.startsWith('permissions:'));
  assert({
    given:
      'a countdown inside the microphone lead, whose speaker capture has not heard',
    should:
      'ask capture to hold the clock, then read the session again before any open',
    actual: [gates.length > 0, gate >= 0 && reread > gate && reread < open],
    expected: [true, true],
  });
});

test('without floor governance a pass closes as ever and opens nothing (ADR 0943)', async () => {
  const { world, negative, judge, writes } = await floorChange();
  let governing = false;
  const gated = createRoundMediaOperations({
    ...world.input,
    governs: () => governing,
  });
  await gated.reconcile(world.roundId);
  const ungoverned = writes();
  const heldBack = world.connected.get(world.identity(negative.id))?.publish;
  world.journal.length = 0;
  governing = true;
  await gated.reconcile(world.roundId);
  assert({
    given:
      'a stale judge microphone and a debater due to open, while this process does not govern',
    should:
      'close the judge, move the debater’s subscription but publish nothing; once it governs, open the debater',
    actual: [ungoverned, heldBack, writes()],
    expected: [
      [
        `permissions:${world.identity(judge.id)}:-`,
        `permissions:${world.identity(negative.id)}:-`,
      ],
      [],
      [`permissions:${world.identity(negative.id)}:camera+microphone`],
    ],
  });
});

test('without floor governance a join token publishes nothing (ADR 0943)', async () => {
  const world = createMediaWorld();
  const operations = createRoundMediaOperations({
    ...world.input,
    governs: () => false,
  });
  const [affirmative] = world.seats;
  const admission = await operations.session(
    world.roundId,
    affirmative.actorId,
  );
  const claims = JSON.parse(
    Buffer.from(admission.token.split('.')[1]!, 'base64url').toString(),
  ) as { video: { canPublish: boolean; canPublishSources?: unknown[] } };
  assert({
    given: 'a debater joining while this process does not govern',
    should: 'be admitted with a token that can publish nothing',
    actual: [claims.video.canPublish, claims.video.canPublishSources ?? []],
    expected: [false, []],
  });
});

test('governance is read again under the lock, so an open planned while it held is refused once it has not (ADR 0943)', async () => {
  const { world, negative, writes } = await floorChange();
  // Governs while the pass plans, then no longer when the write is authorized.
  let reads = 0;
  const shortened = createRoundMediaOperations({
    ...world.input,
    governs: () => reads++ === 0,
  });
  await shortened.reconcile(world.roundId).catch(() => undefined);
  const opened = writes().filter((entry) =>
    entry.startsWith(`permissions:${world.identity(negative.id)}:camera`),
  );
  assert({
    given:
      'a pass that planned the debater’s open while governing, with governance gone at the lock',
    should: 'send no write that adds a source',
    actual: [opened, world.connected.get(world.identity(negative.id))?.publish],
    expected: [[], []],
  });
});
