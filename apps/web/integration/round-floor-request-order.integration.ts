import { instantMs } from '@daisy/clock';
import { requireTestServices } from '@daisy/config';
import { isAppError } from '@daisy/errors';
import {
  affirmativeSide,
  judgeSeat,
  negativeSide,
  sideSeat,
  type SeatRef,
} from '@daisy/protocol/seats';
import { createId } from '@paralleldrive/cuid2';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { raisedHandsSelection } from './foundation-selection.test-support';
import { everyoneReady } from './round-judging.test-support';
import {
  launchRuntimeRound,
  withRoomRuntime,
} from './round-runtime.test-support';

setupRitewayBun();
requireTestServices(process.env);

/**
 * ADR 0939's total order of standing requests (INTJ-2, ISSUE-1565): requests
 * stand in database time, then seat order, never in the order the app
 * received them. Raised hands are the kind several seats hold at once (the
 * moderator answers them), so three seated judges raise them through the real
 * command operation against PostgreSQL.
 */
type Fixture = Parameters<Parameters<typeof withRoomRuntime>[0]>[0];
type Caller = Fixture['host'];

const moderatorSeat: SeatRef = { kind: 'moderator', slot: 0 };

/** The database's own clock, as an instant the round runtime accepts. */
const databaseNow = async (sql: Fixture['sql']) => {
  const [row] = await sql<
    { now: string }[]
  >`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as now`;
  return row!.now;
};

/** A live Round taking raised hands, its constructive open: two debaters, three judges and the moderator. */
async function handsRound(f: Fixture) {
  const judges = [await f.member(), await f.member(), await f.member()];
  const moderator = await f.member();
  const seats: readonly (readonly [Caller, SeatRef])[] = [
    [f.host, sideSeat(affirmativeSide)],
    [f.guest, sideSeat(negativeSide)],
    ...judges.map((judge, slot) => [judge, judgeSeat(slot)] as const),
    [moderator, moderatorSeat],
  ];
  let room = (await f.create({ selection: raisedHandsSelection })).view;
  for (const [who, seat] of seats)
    room = (await f.command(who, room, { type: 'claim-seat', seat })).view;
  room = await everyoneReady(
    f,
    room,
    seats.map(([who]) => who),
  );
  const { roundId, operations } = await launchRuntimeRound(f, room);
  await operations.tick(roundId);
  const live = (await f.store.getRound(roundId))!;
  const open = live.segments.find((segment) => segment.endedAt === null);
  if (!open) throw new Error('The constructive did not open');
  const seatOf = (judge: Caller) =>
    live.participants.find((p) => p.actorId === judge.actorId)!.id;
  return {
    roundId,
    operations,
    sequence: open.sequence,
    /** In seat order: judge slot 0, 1, 2. */
    judges: judges.map((judge) => ({ judge, seatId: seatOf(judge) })),
  };
}

type Hands = Awaited<ReturnType<typeof handsRound>>;
type Hand = Hands['judges'][number];

/**
 * A judge's Raise hand as a client sends it: at the version it last read. A
 * stale version is refused before anything is written, so it reads again and
 * resends, as the room's command form does.
 */
async function raiseHand(f: Fixture, hands: Hands, { judge, seatId }: Hand) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const { version } = (await f.store.getRound(hands.roundId))!;
    try {
      return await hands.operations.command(
        { kind: 'human', actorId: judge.actorId },
        hands.roundId,
        {
          version: 1,
          commandId: createId(),
          expectedVersion: version,
          command: {
            type: 'request_floor',
            participantId: seatId,
            sequence: hands.sequence,
            kind: 'hand',
          },
        },
      );
    } catch (error) {
      if (
        isAppError(error) &&
        'reason' in error &&
        error.reason === 'stale-version'
      )
        continue;
      throw error;
    }
  }
  throw new Error('The Round moved past ten fresh reads');
}

/** Each judge's seat slot, in the order their request_floor commands committed. */
const committedSlots = async (f: Fixture, hands: Hands) => {
  const rows = await f.sql<
    { actor_id: string }[]
  >`select actor_id from round_commands where round_id=${hands.roundId} and type='request_floor' order by resulting_version`;
  return rows.map((row) =>
    hands.judges.findIndex(({ judge }) => judge.actorId === row.actor_id),
  );
};

/** The standing requests in the checkpoint's order, each as its seat slot and database instant. */
const standing = async (f: Fixture, hands: Hands) => {
  const { interjection } = (await f.store.getRound(hands.roundId))!.checkpoint;
  if (interjection.phase !== 'requested')
    throw new Error(`Expected standing requests, got ${interjection.phase}`);
  return interjection.requests.map((request) => ({
    slot: hands.judges.findIndex(
      ({ seatId }) => seatId === request.participant_id,
    ),
    atMs: instantMs(request.requested_at),
  }));
};

/** Until this many of the suite's sessions wait on a lock: an observed barrier, never a timing window. */
async function lockWaiters(f: Fixture, count: number) {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const [row] = await f.sql<
      { waiting: number }[]
    >`select count(*)::int as waiting from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`;
    if (row!.waiting >= count) return;
  }
  throw new Error('The raised hands never reached the Round lock');
}

test('hands raised at once stand in the database time each committed at, whatever the order the app received them (ISSUE-1565)', async () => {
  await withRoomRuntime(async (f) => {
    const hands = await handsRound(f);
    // The Round's row is held, so every press reaches its lock and waits there.
    const { promise: held, resolve: hold } = Promise.withResolvers<void>();
    const { promise: released, resolve: release } =
      Promise.withResolvers<void>();
    const blocker = f.sql.begin(async (tx) => {
      await tx`select id from rounds where id=${hands.roundId} for no key update`;
      hold();
      await released;
    });
    await held;
    const before = instantMs(await databaseNow(f.sql));
    // The app receives them in reverse seat order, each queued before the next.
    const presses: Promise<unknown>[] = [];
    try {
      for (const [index, hand] of [...hands.judges].reverse().entries()) {
        presses.push(raiseHand(f, hands, hand));
        await lockWaiters(f, index + 1);
      }
    } finally {
      release();
      await blocker;
    }
    const results = await Promise.allSettled(presses);
    const after = instantMs(await databaseNow(f.sql));
    const requests = await standing(f, hands);
    const committed = await committedSlots(f, hands);
    const atOf = (slot: number) =>
      requests.find((request) => request.slot === slot)!.atMs;
    assert({
      given:
        'three judges raising a hand at one version, queued behind the Round lock in reverse seat order',
      should:
        'commit all three, stamp each with the database instant it committed at, and stand them in database time, then seat order',
      actual: {
        statuses: results.map((result) => result.status),
        standing: requests.map((request) => request.slot),
        // Database time follows the commits: no request stands before one committed earlier.
        timeFollowsCommits: committed.every(
          (slot, index) =>
            index === 0 || atOf(slot) >= atOf(committed[index - 1]!),
        ),
        withinDatabaseClock: requests.every(
          ({ atMs }) => atMs >= before && atMs <= after,
        ),
      },
      expected: {
        statuses: ['fulfilled', 'fulfilled', 'fulfilled'],
        standing: [...requests]
          .sort((a, b) => a.atMs - b.atMs || a.slot - b.slot)
          .map((request) => request.slot),
        timeFollowsCommits: true,
        withinDatabaseClock: true,
      },
    });
  });
});

test('hands raised at one database instant stand in seat order, not the order they arrived and committed in (ISSUE-1565)', async () => {
  // The database clock, read on the suite's own connection, until it is frozen.
  let clock: Fixture['sql'] | null = null;
  let frozenAt: string | null = null;
  await withRoomRuntime(
    async (f) => {
      clock = f.sql;
      const hands = await handsRound(f);
      // From here every command reads one database instant.
      const instant = await databaseNow(f.sql);
      frozenAt = instant;
      // Arrival and commit in reverse seat order: the third judge first.
      for (const hand of [...hands.judges].reverse())
        await raiseHand(f, hands, hand);
      const requests = await standing(f, hands);
      assert({
        given:
          'three judges raising a hand one after another, in reverse seat order, at the same database instant',
        should: 'stand them in seat order, the reverse of how they arrived',
        actual: {
          committed: await committedSlots(f, hands),
          standing: requests.map((request) => request.slot),
          oneInstant: requests.every(
            (request) => request.atMs === instantMs(instant),
          ),
        },
        expected: {
          committed: [2, 1, 0],
          standing: [0, 1, 2],
          oneInstant: true,
        },
      });
    },
    {
      roundTime: async () => {
        if (frozenAt !== null) return frozenAt;
        if (clock === null) throw new Error('No database clock yet');
        return databaseNow(clock);
      },
    },
  );
});
