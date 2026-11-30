import { assert, setupRitewayBun, test } from 'riteway/bun';
import { observeFloor } from './floor-telemetry';
import type { MediaOperationInput } from './operation-context';

setupRitewayBun();

const at = (ms: number) => new Date(ms).toISOString();
const fence = { sessionId: 's', owner: 'owner', epoch: 1 };
const round = {
  startedAt: at(0),
  rules: { countdownMs: 1_000, segments: [{}, {}] },
  checkpoint: null,
  segments: [
    {
      startedAt: at(1_000),
      endedAt: at(4_000),
      durationMs: 60_000,
    },
  ],
};

/** A pass's collaborators, each advancing the clock as a slow call would. */
const world = () => {
  let now = 5_000;
  const lines: { event: string; fields: Record<string, unknown> }[] = [];
  const input = {
    now: () => now,
    logger: {
      log: (event: string, fields: Record<string, unknown>) =>
        lines.push({ event, fields }),
    },
    store: {
      claimMediaReconcile: async () => ({
        kind: 'claimed',
        roundId: 'round',
        roomName: 'room',
        fence,
      }),
      beginMediaMutation: async (begin: {
        authorize: (context: unknown) => void;
      }) => {
        begin.authorize({ round, now: at(now) });
        return { id: 'mutation' };
      },
      finishMediaReconcile: async () => {
        now += 10;
        return { retired: null };
      },
    },
    media: {
      exists: async () => {
        now += 20;
        return true;
      },
      publicationPermissions: async () => {
        now += 30;
        return [
          { identity: 'a', grants: { publish: ['microphone'] } },
          { identity: 'b', grants: { publish: ['camera'] } },
        ];
      },
      permissions: async () => {
        now += 40;
      },
      joinToken: async () => 'token',
    },
  } as unknown as MediaOperationInput;
  return { input, lines, later: (ms: number) => (now += ms) };
};
const permissions = (publish: string[]) => ({
  publish,
  subscribe: true,
  hidden: false,
  capture: false,
});
const claimed = async (observed: MediaOperationInput) =>
  observed.store.claimMediaReconcile({
    sessionId: 's',
    owner: 'owner',
  } as never);

test('a pass reports what it spent, and the floor it moved with its mover', async () => {
  const { input, lines } = world();
  const floor = observeFloor(input);
  const observed = floor.input;
  await floor.asMover('tick', async () => {
    await claimed(observed);
    await observed.media.exists('room');
    await observed.media.publicationPermissions('room');
    await observed.store.beginMediaMutation({
      ...fence,
      authorize: () => undefined,
    } as never);
    await observed.media.permissions(
      'room',
      'a',
      permissions(['camera']) as never,
    );
    await observed.store.finishMediaReconcile({ ...fence } as never);
  });
  assert({
    given: 'a tick pass that closed a microphone',
    should: 'log the floor move and then the pass, with no personal data',
    actual: lines,
    expected: [
      {
        event: 'round.media.floor_moved',
        fields: {
          roundId: 'round',
          mover: 'tick',
          dueAtMs: 5_000,
          appliedAtMs: 5_090,
        },
      },
      {
        event: 'round.media.pass',
        fields: {
          roundId: 'round',
          mover: 'tick',
          durationMs: 100,
          vendorCalls: 3,
          vendorMs: 90,
          permissionWrites: 1,
          vendorCallsOutsidePasses: 0,
        },
      },
    ],
  });
});

test('a write that leaves the microphone alone is not a floor move', async () => {
  const { input, lines } = world();
  const { input: observed } = observeFloor(input);
  await claimed(observed);
  await observed.media.publicationPermissions('room');
  await observed.store.beginMediaMutation({
    ...fence,
    authorize: () => undefined,
  } as never);
  await observed.media.permissions(
    'room',
    'b',
    permissions(['camera', 'screen_share']) as never,
  );
  await observed.store.finishMediaReconcile({ ...fence } as never);
  assert({
    given: 'a seat whose other sources changed',
    should: 'log only the pass, by a browser since no other mover said so',
    actual: lines.map(({ event, fields }) => [event, fields.mover]),
    expected: [['round.media.pass', 'browser']],
  });
});

test('a vendor write that fails moves no floor', async () => {
  const { input, lines } = world();
  (input.media as { permissions: unknown }).permissions = async () => {
    throw Error('unavailable');
  };
  const { input: observed } = observeFloor(input);
  await claimed(observed);
  await observed.media.publicationPermissions('room');
  await observed.store.beginMediaMutation({
    ...fence,
    authorize: () => undefined,
  } as never);
  const refused = await observed.media
    .permissions('room', 'a', permissions([]) as never)
    .then(
      () => 'resolved',
      (error: Error) => error.message,
    );
  await observed.store.finishMediaReconcile({ ...fence } as never);
  assert({
    given: 'LiveKit refusing the write',
    should: 'pass the refusal on, count the call and log no floor move',
    actual: [
      refused,
      lines.map(({ event }) => event),
      lines[0]?.fields.vendorCalls,
    ],
    expected: ['unavailable', ['round.media.pass'], 2],
  });
});

test('vendor calls outside any pass reach the next pass this process logs', async () => {
  const { input, lines } = world();
  const { input: observed } = observeFloor(input);
  await observed.media.exists('room');
  await observed.media.exists('room');
  await claimed(observed);
  await observed.store.finishMediaReconcile({ ...fence } as never);
  await claimed(observed);
  await observed.store.finishMediaReconcile({ ...fence } as never);
  assert({
    given: 'two reads of a room with no pass running, then two passes',
    should: 'count them once, on the first pass',
    actual: lines.map(({ fields }) => fields.vendorCallsOutsidePasses),
    expected: [2, 0],
  });
});

test('a pass whose finish fails still logs and leaves nothing open', async () => {
  const { input, lines } = world();
  (input.store as { finishMediaReconcile: unknown }).finishMediaReconcile =
    async () => {
      throw Error('connection lost');
    };
  const { input: observed } = observeFloor(input);
  await claimed(observed);
  const refused = await observed.store
    .finishMediaReconcile({ ...fence } as never)
    .catch((error: Error) => error.message);
  await observed.media.exists('room');
  await claimed(observed);
  assert({
    given: 'a finish that fails, then a later room read',
    should: 'log the pass and count the read as outside any pass',
    actual: [refused, lines.length],
    expected: ['connection lost', 1],
  });
});

test('a pass that serves a floor request is due when the floor was asked for', async () => {
  const { input, lines } = world();
  const floor = observeFloor({
    ...input,
    store: {
      ...input.store,
      requestMediaFloor: async () => ({
        kind: 'requested',
        sessionId: 's',
        version: 2,
        requestedAt: at(5_002),
      }),
    },
  } as unknown as MediaOperationInput);
  const observed = floor.input;
  await floor.asMover('command', async () => {
    await observed.store.requestMediaFloor({ roundId: 'round' });
    await claimed(observed);
    await observed.media.publicationPermissions('room');
    await observed.store.beginMediaMutation({
      ...fence,
      authorize: () => undefined,
    } as never);
    await observed.media.permissions(
      'room',
      'a',
      permissions(['camera']) as never,
    );
    await observed.store.finishMediaReconcile({ ...fence } as never);
  });
  assert({
    given: 'a commit that asked for the floor after the clock last moved it',
    should: 'log the move as due at the request, with the command as mover',
    actual: lines.find(({ event }) => event === 'round.media.floor_moved')
      ?.fields,
    expected: {
      roundId: 'round',
      mover: 'command',
      dueAtMs: 5_002,
      appliedAtMs: 5_070,
    },
  });
});

test("the tick's own floor request leaves the due instant to the clock", async () => {
  const { input, lines } = world();
  const floor = observeFloor({
    ...input,
    store: {
      ...input.store,
      requestMediaFloor: async () => ({
        kind: 'requested',
        sessionId: 's',
        version: 2,
        requestedAt: at(5_002),
      }),
    },
  } as unknown as MediaOperationInput);
  const observed = floor.input;
  await floor.asMover('tick', async () => {
    await observed.store.requestMediaFloor({ roundId: 'round' });
    await claimed(observed);
    await observed.media.publicationPermissions('room');
    await observed.store.beginMediaMutation({
      ...fence,
      authorize: () => undefined,
    } as never);
    await observed.media.permissions(
      'room',
      'a',
      permissions(['camera']) as never,
    );
    await observed.store.finishMediaReconcile({ ...fence } as never);
  });
  assert({
    given: 'a tick that asked for a floor the clock moved earlier',
    should:
      'log the move as due when the clock moved it, not when the tick asked',
    actual: lines.find(({ event }) => event === 'round.media.floor_moved')
      ?.fields.dueAtMs,
    expected: 5_000,
  });
});

test("a pass a browser's loop claims for a commit's floor request names the commit (FAST-11)", async () => {
  const { input, lines } = world();
  const floor = observeFloor({
    ...input,
    store: {
      ...input.store,
      requestMediaFloor: async () => ({
        kind: 'requested',
        sessionId: 's',
        version: 2,
        requestedAt: at(5_002),
      }),
    },
  } as unknown as MediaOperationInput);
  const observed = floor.input;
  await floor.asMover('command', () =>
    observed.store.requestMediaFloor({ roundId: 'round' }),
  );
  // The session's one polling loop, started by a browser read, claims.
  await claimed(observed);
  await observed.media.publicationPermissions('room');
  await observed.store.beginMediaMutation({
    ...fence,
    authorize: () => undefined,
  } as never);
  await observed.media.permissions(
    'room',
    'a',
    permissions(['camera']) as never,
  );
  await observed.store.finishMediaReconcile({ ...fence } as never);
  assert({
    given:
      "a commit's floor request served by a pass the browser's loop claimed",
    should: 'log the move with the command as mover, due at its request',
    actual: lines.find(({ event }) => event === 'round.media.floor_moved')
      ?.fields,
    expected: {
      roundId: 'round',
      mover: 'command',
      dueAtMs: 5_002,
      appliedAtMs: 5_070,
    },
  });
});

/** A floor request by `asker`, then a pass a browser's loop claims after `laterMs`. */
const servedLater = async (asker: 'command' | 'guard', laterMs: number) => {
  const { input, lines, later } = world();
  const floor = observeFloor({
    ...input,
    store: {
      ...input.store,
      requestMediaFloor: async () => ({
        kind: 'requested',
        sessionId: 's',
        version: 2,
        requestedAt: at(5_002),
      }),
    },
  } as unknown as MediaOperationInput);
  const observed = floor.input;
  await floor.asMover(asker, () =>
    observed.store.requestMediaFloor({ roundId: 'round' }),
  );
  later(laterMs);
  await claimed(observed);
  await observed.media.publicationPermissions('room');
  await observed.store.beginMediaMutation({
    ...fence,
    authorize: () => undefined,
  } as never);
  await observed.media.permissions(
    'room',
    'a',
    permissions(['camera']) as never,
  );
  await observed.store.finishMediaReconcile({ ...fence } as never);
  const moved = lines.find(({ event }) => event === 'round.media.floor_moved');
  return { mover: moved?.fields.mover, dueAtMs: moved?.fields.dueAtMs };
};

test('a floor request no pass here claimed within a minute names no later pass', async () => {
  assert({
    given:
      "a commit's floor request another process served, and a pass here 61 s later",
    should: 'log that pass as its own loop’s, due when the clock moved',
    actual: await servedLater('command', 61_000),
    expected: { mover: 'browser', dueAtMs: 5_000 },
  });
});

test("a floor guard's resume served by a browser's loop names the guard", async () => {
  assert({
    given:
      'the guard asking for the floor when its lapse ended, served by a browser read’s loop',
    should: 'log the move with the guard as mover, due at its request',
    actual: await servedLater('guard', 0),
    expected: { mover: 'guard', dueAtMs: 5_002 },
  });
});
