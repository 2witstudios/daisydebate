import {
  mediaPhase,
  mediaRoomFate,
  nextRoomVacancy,
} from '@daisy/debate-engine';
import type { MediaReconcileFence } from '../src/media-reconcile-store';
import {
  mediaTestHuman,
  mediaTestStore,
  mediaTestTick,
} from './media-session.test-support';
import { admitsPrincipalAccess } from '@daisy/auth/authorization';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { assertRejects } from '@daisy/errors/testing';
import { requireTestServices } from '@daisy/config';
import { createId } from '@paralleldrive/cuid2';
import { withFixture } from './constraint-helpers';
import { postgresInstantMs } from '../src/raw-rows';
setupRitewayBun();
const { databaseUrl } = requireTestServices(process.env);

/** A room-creating vendor intent under `fence`, with nothing more to authorize. */
const beginCreate = (
  store: ReturnType<typeof mediaTestStore>,
  fence: MediaReconcileFence,
) =>
  store.beginMediaMutation({
    ...fence,
    intent: { kind: 'create', identity: null, payload: {} },
    buildProjection: mediaTestTick,
    admits: admitsPrincipalAccess,
    authorize: () => undefined,
  });

async function reconcileFixture(fixture: Parameters<typeof mediaTestHuman>[0]) {
  const { roundId, seat } = await mediaTestHuman(fixture);
  const store = mediaTestStore(fixture.sql);
  const caller = { actorId: seat.actorId, admits: admitsPrincipalAccess };
  const binding = await store.ensureBinding({
    mediaPhase,
    roundId,
    caller,
    buildProjection: mediaTestTick,
  });
  /** The seated human asks this store for a reconcile. */
  const request = (by: typeof store = store) =>
    by.requestMediaReconcile({ roundId, caller });
  return { roundId, seat, store, binding, request };
}

type Fixture = Parameters<typeof mediaTestHuman>[0];

/** The database clock now: a claim that stamps its start after this began after it. */
async function databaseNow(fixture: Fixture) {
  const [row] = await fixture.sql`select clock_timestamp() as now`;
  return postgresInstantMs.parse(row.now);
}

/**
 * Restarts the last pass's 500 ms interval at the database's own instant, so a
 * claim that must land inside it does by the clock the store reads, however
 * long the runner took over the steps before it (ISSUE-1576). Returns the
 * start it replaced, so a case still proves the last claim stamped its own.
 */
async function passJustStarted(fixture: Fixture, sessionId: string) {
  const [row] = await fixture.sql`update media_sessions m
    set reconcile_started_at=clock_timestamp()
    from (select reconcile_started_at as prior from media_sessions where id=${sessionId}) p
    where m.id=${sessionId} returning p.prior`;
  return postgresInstantMs.parse(row.prior);
}

test('durable reconcile claims serve only the request horizon they actually started with', async () => {
  await withFixture(databaseUrl, async (fixture) => {
    const { store, binding, request } = await reconcileFixture(fixture);
    const otherProcess = mediaTestStore(fixture.sql);
    try {
      const first = await request();
      const claimedAfter = await databaseNow(fixture);
      const claim = await store.claimMediaReconcile({
        sessionId: binding.sessionId,
        owner: createId(),
      });
      if (claim.kind !== 'claimed')
        throw new Error('First reconcile was not claimed');
      const second = await request(otherProcess);
      const competing = await otherProcess.claimMediaReconcile({
        sessionId: binding.sessionId,
        owner: createId(),
      });
      await store.finishMediaReconcile({
        roomFate: mediaRoomFate(6_000),
        roomVacancy: nextRoomVacancy,
        seen: null,
        mediaPhase,
        ...claim.fence,
        absenceProof: await store.prepareMediaAbsenceProof(claim.fence),
        clean: true,
      });
      const progress = await store.mediaReconcileProgress(binding.sessionId);
      assert({
        given: 'a second request arriving after an in-flight run starts',
        should:
          'serialize across instances without claiming that the old run served it',
        actual: [
          first.version,
          second.version,
          claim.runningVersion,
          competing.kind,
          progress.servedVersion,
          progress.endedAt,
        ],
        expected: [1, 2, 1, 'wait', 1, null],
      });
      const stamped = await passJustStarted(fixture, binding.sessionId);
      const immediate = await store.claimMediaReconcile({
        sessionId: binding.sessionId,
        owner: createId(),
      });
      assert({
        given:
          'a claim that stamped its own start, then a new claim inside the 500ms minimum interval',
        should: 'return the next scheduling instant instead of running twice',
        actual: [stamped >= claimedAfter, immediate.kind],
        expected: [true, 'wait'],
      });
    } finally {
      await fixture.sql.unsafe('delete from media_sessions where id=$1', [
        binding.sessionId,
      ]);
    }
  });
});

test('a verified absence retires the room, and a late acknowledgement cannot rewrite that', async () => {
  await withFixture(databaseUrl, async (fixture) => {
    const { roundId, seat, store, binding, request } =
      await reconcileFixture(fixture);
    try {
      await request();
      const claim = await store.claimMediaReconcile({
        sessionId: binding.sessionId,
        owner: createId(),
      });
      if (claim.kind !== 'claimed') throw new Error('Missing initial claim');
      const intent = await beginCreate(store, claim.fence);
      // Persisted process-crash state: no outcome arrived and the old owner's lease is expired.
      await fixture.sql.unsafe(
        "update media_sessions set reconcile_lease_until=clock_timestamp()-interval '1 second', reconcile_started_at=clock_timestamp()-interval '1 second' where id=$1",
        [binding.sessionId],
      );
      const restarted = mediaTestStore(fixture.sql);
      const recovery = await restarted.claimMediaReconcile({
        sessionId: binding.sessionId,
        owner: createId(),
      });
      if (recovery.kind !== 'claimed')
        throw new Error('Missing recovery claim');
      await assertRejects({
        given: 'a new process with an unresolved pre-crash creation',
        should: 'refuse another opening mutation',
        actual: () => beginCreate(restarted, recovery.fence),
        code: 'CONFLICT',
      });
      let signed = false;
      await assertRejects({
        given: 'unsafe persisted admission',
        should: 'refuse before signing a token',
        actual: () =>
          restarted.issueMediaToken({
            mediaPhase,
            roundId,
            principal: {
              kind: 'human',
              actorId: seat.actorId,
            },
            admits: admitsPrincipalAccess,
            buildProjection: mediaTestTick,
            sign: async () => {
              signed = true;
              return 'must-never-sign';
            },
          }),
        code: 'INFRASTRUCTURE',
      });
      const result = await restarted.finishMediaReconcile({
        roomFate: mediaRoomFate(6_000),
        roomVacancy: nextRoomVacancy,
        seen: null,
        mediaPhase,
        ...recovery.fence,
        absenceProof: await restarted.prepareMediaAbsenceProof(recovery.fence),
        clean: true,
      });
      assert({
        given:
          'one provider absence observation while old creation is still unresolved',
        should:
          'retire the room under a fresh name, sign nothing, and never stamp ended',
        actual: [
          result.safe,
          result.ended,
          result.fate,
          signed,
          (await restarted.mediaReconcileProgress(binding.sessionId)).endedAt,
          (
            await fixture.sql`select room_name from media_sessions where id=${binding.sessionId}`
          )[0]!.room_name !== binding.roomName,
        ],
        expected: [
          true,
          false,
          { kind: 'rotate', cause: 'absent' },
          false,
          null,
          true,
        ],
      });
      await restarted.settleMediaMutation(intent, 'succeeded');
      assert({
        given: 'a late real success response for the retired room',
        should: 'leave the intent superseded and the session safe',
        actual: [
          (
            await fixture.sql`select outcome from media_vendor_mutations where id=${intent}`
          )[0]!.outcome,
          (await restarted.mediaReconcileProgress(binding.sessionId)).unsafeAt,
        ],
        expected: ['superseded', null],
      });
    } finally {
      await fixture.sql.unsafe('delete from media_sessions where id=$1', [
        binding.sessionId,
      ]);
    }
  });
});

test('absence proof cannot cross a different reconciliation fence or later mutation horizon', async () => {
  await withFixture(databaseUrl, async (fixture) => {
    const { store, binding } = await reconcileFixture(fixture);
    try {
      const claim = await store.claimMediaReconcile({
        sessionId: binding.sessionId,
        owner: createId(),
      });
      if (claim.kind !== 'claimed') throw new Error('Missing proof claim');
      const proof = await store.prepareMediaAbsenceProof(claim.fence);
      const intent = await beginCreate(store, claim.fence);
      await store.markMediaUnsafe(claim.fence);
      assert({
        given: 'an outstanding actual durable intent',
        should: 'count it in the horizon of a proof prepared now',
        actual: (await store.prepareMediaAbsenceProof(claim.fence))
          ?.mutationHorizon,
        expected: 1,
      });
      await store.settleMediaMutation(intent, 'succeeded');
      const result = await store.finishMediaReconcile({
        roomFate: mediaRoomFate(6_000),
        roomVacancy: nextRoomVacancy,
        seen: null,
        mediaPhase,
        ...claim.fence,
        absenceProof: proof,
        clean: true,
      });
      assert({
        given:
          'an old proof followed by a newly dispatched and settled mutation',
        should:
          'retain uncertainty because the immutable mutation horizon changed',
        actual: result.safe,
        expected: false,
      });
      await fixture.sql`update media_sessions set reconcile_started_at=reconcile_started_at-interval '1 second' where id=${binding.sessionId}`;
      const next = await store.claimMediaReconcile({
        sessionId: binding.sessionId,
        owner: createId(),
      });
      if (next.kind !== 'claimed') throw new Error('Missing next proof claim');
      const current = await store.prepareMediaAbsenceProof(next.fence);
      if (!current) throw new Error('Mutation horizon missing');
      const refused = await store.finishMediaReconcile({
        roomFate: mediaRoomFate(6_000),
        roomVacancy: nextRoomVacancy,
        seen: null,
        mediaPhase,
        ...next.fence,
        absenceProof: { ...current, owner: claim.fence.owner },
        clean: true,
      });
      assert({
        given: 'a settled horizon bearing a different owner fence',
        should: 'retain uncertainty',
        actual: refused.safe,
        expected: false,
      });
    } finally {
      await fixture.sql`delete from media_sessions where id=${binding.sessionId}`;
    }
  });
});

test('an aborted reconcile past its lease never holds media admission', async () => {
  await withFixture(databaseUrl, async (fixture) => {
    const { roundId, seat, store, binding } = await reconcileFixture(fixture);
    const admit = () =>
      store.issueMediaToken({
        mediaPhase,
        roundId,
        principal: {
          kind: 'human',
          actorId: seat.actorId,
        },
        admits: admitsPrincipalAccess,
        buildProjection: mediaTestTick,
        sign: async () => 'signed',
      });
    const reconciling = async () =>
      (
        await store.readMediaSession({
          roundId,
          admits: admitsPrincipalAccess,
          buildProjection: mediaTestTick,
        })
      )?.reconciling;
    try {
      const claim = await store.claimMediaReconcile({
        sessionId: binding.sessionId,
        owner: createId(),
      });
      if (claim.kind !== 'claimed') throw new Error('Missing claim');
      const live = await reconciling();
      await assertRejects({
        given: 'a reconcile inside its lease',
        should: 'refuse admission for now',
        actual: admit,
        code: 'INFRASTRUCTURE',
      });
      // The owner crashed: its row stays, but its lease ran out on the database clock.
      await fixture.sql`update media_sessions set reconcile_lease_until=clock_timestamp()-interval '1 second' where id=${binding.sessionId}`;
      assert({
        given: 'the same owner after its lease expired',
        should: 'report no live reconcile and admit the human',
        actual: [live, await reconciling(), await admit()],
        expected: [true, false, 'signed'],
      });
    } finally {
      await fixture.sql`delete from media_sessions where id=${binding.sessionId}`;
    }
  });
});

test('a floor request is never early, and a claim it leaves unserved skips the minimum interval', async () => {
  await withFixture(databaseUrl, async (fixture) => {
    const { roundId, store, binding } = await reconcileFixture(fixture);
    const finish = (fence: MediaReconcileFence) =>
      store.finishMediaReconcile({
        roomFate: mediaRoomFate(6_000),
        roomVacancy: nextRoomVacancy,
        seen: null,
        mediaPhase,
        ...fence,
        absenceProof: null,
        clean: true,
      });
    const claimNow = () =>
      store.claimMediaReconcile({
        sessionId: binding.sessionId,
        owner: createId(),
      });
    const firstAfter = await databaseNow(fixture);
    const first = await claimNow();
    if (first.kind !== 'claimed') throw new Error('First pass not claimed');
    await finish(first.fence);
    const early = await store.requestMediaFloor({
      roundId,
      at: new Date(Date.now() + 60_000).toISOString(),
    });
    const firstStamped = await passJustStarted(fixture, binding.sessionId);
    const paced = await claimNow();
    const requested = await store.requestMediaFloor({ roundId });
    const floorAfter = await databaseNow(fixture);
    const floor = await claimNow();
    if (floor.kind === 'claimed') await finish(floor.fence);
    const floorStamped = await passJustStarted(fixture, binding.sessionId);
    const served = await claimNow();
    const already = await store.requestMediaFloor({
      roundId,
      at: new Date(Date.now() - 60_000).toISOString(),
    });
    assert({
      given: 'an instant a minute ago, with a pass started since',
      should: 'say a pass already served it, and stamp nothing',
      actual: already.kind,
      expected: 'served',
    });
    assert({
      given:
        'a pass just finished, a floor request a minute early, then one now',
      should:
        'stamp nothing early; claim at once for the floor request; then pace again once a pass started after it, each claim having stamped its own start',
      actual: [
        early.kind === 'early' && early.inMs > 59_000,
        paced.kind === 'wait' && paced.reason,
        requested.kind === 'requested' &&
          requested.sessionId === binding.sessionId,
        floor.kind === 'claimed' &&
          requested.kind === 'requested' &&
          floor.runningVersion >= requested.version,
        served.kind === 'wait' && served.reason,
        firstStamped >= firstAfter,
        floorStamped >= floorAfter,
      ],
      expected: [true, 'interval', true, true, 'interval', true, true],
    });
    await store.requestMediaFloor({ roundId });
    const failing = await claimNow();
    if (failing.kind !== 'claimed') throw new Error('Failing pass not claimed');
    await store.finishMediaReconcile({
      roomFate: mediaRoomFate(6_000),
      roomVacancy: nextRoomVacancy,
      seen: null,
      mediaPhase,
      ...failing.fence,
      absenceProof: null,
      clean: false,
    });
    const retry = await claimNow();
    const tickRead = (
      await store.activeMediaSessions({ floorClock: (facts) => facts })
    ).find((session) => session.roundId === roundId);
    assert({
      given: 'a pass that finished unclean an instant after it started',
      should:
        'let the next claim through at once, and read as claimable on the tick',
      actual: [retry.kind, tickRead?.lastPassClean],
      expected: ['claimed', false],
    });
    assert({
      given: 'a Round with no media session',
      should: 'ask for nothing',
      actual: (await store.requestMediaFloor({ roundId: createId() })).kind,
      expected: 'none',
    });
  });
});

test('a batch journals its writes in one transaction, blocks the next write until settled, and settles in one', async () => {
  await withFixture(databaseUrl, async (fixture) => {
    const { store, binding } = await reconcileFixture(fixture);
    const claim = await store.claimMediaReconcile({
      sessionId: binding.sessionId,
      owner: createId(),
    });
    if (claim.kind !== 'claimed') throw new Error('Pass not claimed');
    const permissions = (publish: ('camera' | 'microphone')[]) => ({
      kind: 'permissions' as const,
      identity: binding.identity,
      payload: {
        publish,
        subscribe: true,
        hidden: false,
        capture: false as const,
      },
    });
    const authorized: (string | null)[] = [];
    const ids = await store.beginMediaMutations({
      ...claim.fence,
      intents: [permissions(['camera']), permissions([])],
      buildProjection: mediaTestTick,
      admits: admitsPrincipalAccess,
      authorize: (context) => {
        authorized.push(context.participantId);
      },
    });
    const pending = async () =>
      (
        await fixture.sql`select count(*)::int as n from media_vendor_mutations where session_id=${binding.sessionId} and settled_at is null`
      )[0].n as number;
    const whilePending = await pending();
    const uncertainWhilePending = await store.mediaSessionUncertain(
      binding.sessionId,
    );
    await assertRejects({
      given: 'a batch still unsettled',
      should: 'refuse the next write',
      actual: () => beginCreate(store, claim.fence),
      code: 'CONFLICT',
    });
    await store.settleMediaMutations(
      ids.map((id) => ({ id, outcome: 'succeeded' as const })),
    );
    assert({
      given: 'two writes begun as one batch and then settled together',
      should:
        'authorize each against its own seat, journal both, read as uncertain until settled, and leave none pending',
      actual: [
        ids.length,
        authorized.length,
        whilePending,
        uncertainWhilePending,
        await pending(),
        await store.mediaSessionUncertain(binding.sessionId),
      ],
      expected: [2, 2, 2, true, 0, false],
    });
  });
});
