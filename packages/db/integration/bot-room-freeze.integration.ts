import { hostWaits } from '@daisy/worker/host';
import { resolveRoomConfiguration } from '@daisy/debate-engine';
import { oneOnOneDefinition, oneOnOneSettings } from '../src/reference-formats';
import { createId } from '@paralleldrive/cuid2';
import { drizzle } from 'drizzle-orm/bun-sql';
import { buildRoomTopic } from '@daisy/protocol/topics';
import { requireTestServices } from '@daisy/config';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { assertRejects } from '@daisy/errors/testing';
import { withBoundedRound } from './bounded-transaction.test-support';
import { createAuthorizationSubject } from './authorization.test-support';
import { validConfig, validRules } from './round-fixtures';
import { roomCommandTransaction } from '../src/room-command-transaction';
import { roomCommandOperations } from '../src/room-command-operations';
import {
  betaAllowance,
  botDebatesReleased,
  botInterjectionsClosed,
  testBotAdmission,
} from './bot-admission.test-support';
import { createCasualJudgeAdmission } from '../src/casual-judge-admission';
import type { ReleaseAdmission } from '../src/flags';
import { interjectionDefaults } from '@daisy/protocol/interjection';
setupRitewayBun();
requireTestServices(process.env);

/** The fixture rules taking points of information at the defaults. */
const pointRules = {
  ...validRules,
  interaction: {
    ...validRules.interaction,
    interjections: [interjectionDefaults.poi],
  },
};

/**
 * A ready Room hosted by an approved member with one bot seat, and its
 * start-round input. A bot debater's Room freezes `rules` (the fixture's by
 * default, which take no interjection).
 */
const withBotRoom = (
  botRole: 'negative' | 'judge',
  work: (value: {
    fixture: Parameters<Parameters<typeof withBoundedRound>[0]>[0];
    run: Parameters<Parameters<typeof withBoundedRound>[0]>[1];
    roomId: string;
    roundId: string;
    common: Omit<Parameters<typeof roomCommandOperations>[0], 'botAdmission'>;
    input: Parameters<
      ReturnType<typeof roomCommandOperations>['executeRoomCommand']
    >[0];
  }) => Promise<void>,
  rules = validRules,
) =>
  withBoundedRound(async (fixture, run) => {
    const caller = await createAuthorizationSubject(fixture);
    const compiled = resolveRoomConfiguration(
      oneOnOneDefinition,
      oneOnOneSettings,
    );
    if (!compiled.ok) throw new Error('Actual judged source did not compile');
    const judged = botRole === 'judge';
    const formatId = judged ? 'one-on-one' : await fixture.format();
    const roomId = createId(),
      roundId = createId(),
      bot = createId();
    await fixture.insert('actors', { id: bot, kind: 'bot' });
    await fixture.insert(
      'bot_profiles',
      {
        actor_id: bot,
        name: 'Fixture bot',
        persona: 'Fixture',
        voice: 'aura-2-thalia-en',
      },
      'actor_id',
    );
    await fixture.insert('rooms', {
      id: roomId,
      host_actor_id: caller.actorId,
      title: 'Admission proof',
      topic: 'Motion',
      visibility: 'private',
      format_id: formatId,
      format_version: judged ? 2 : 1,
      competition_type: 'casual',
      config: judged ? oneOnOneSettings : validConfig,
      execution_plan: {
        preRoundPrep: { enabled: false },
        resolutionDraw: { enabled: false },
      },
      rules_snapshot: judged ? compiled.rules : rules,
      status: 'ready',
    });
    for (const [actorId, role] of [
      [caller.actorId, 'affirmative'],
      [bot, botRole],
    ] as const)
      await fixture.insert('room_participants', {
        id: createId(),
        room_id: roomId,
        actor_id: actorId,
        seat_kind: role === 'judge' ? 'judge' : 'side',
        side: role === 'judge' ? null : role,
        slot: 0,
      });
    const common = {
      database: drizzle({ client: fixture.sql }),
      commandTransaction: roomCommandTransaction(fixture.sql, 2, hostWaits),
      judgeAdmission: createCasualJudgeAdmission({
        nextId: createId,
        policy: {
          decide: betaAllowance().allowance,
          accountEligible: betaAllowance().accountEligible,
        },
      }),
    };
    const input: Parameters<
      ReturnType<typeof roomCommandOperations>['executeRoomCommand']
    >[0] = {
      caller,
      botRelease: botDebatesReleased,
      botInterjectionRelease: botInterjectionsClosed,
      actorId: caller.actorId,
      roomId,
      roundId,
      commandId: createId(),
      payloadDigest: 'a'.repeat(64),
      type: 'start-round',
      targetActorId: null,
      seatsBotDebater: () => botRole !== 'judge',
      formatTuple: null,
      authorizeRead: (state, account) =>
        account?.member === true && state.hostActorId === caller.actorId,
      // The DB adapter receives an accepted pure mutation; no vendor or database is mocked.
      readyAgreements: () => null,
      prepare: async () => (state) => ({
        ok: true,
        mutation: {
          state: {
            ...state,
            status: 'started',
            roundRef: { id: roundId, status: 'active' },
            version: state.version + 1,
            changeVersion: state.changeVersion + 1,
          },
          freeze: true,
          seatsBotDebater: botRole !== 'judge',
          consent: null,
          publishDefinition: false,
          draw: null,
          seatDraw: null,
          roundSeed: null,
          members: [caller.actorId],
        },
      }),
    };
    try {
      fixture.track('rounds', roundId);
      await work({ fixture, run, roomId, roundId, common, input });
    } finally {
      await fixture.sql`delete from outbox where topic=${buildRoomTopic(roomId)}`;
    }
  });

test('bot-debater Room freeze reserves once atomically and replay cannot charge twice', async () => {
  await withBotRoom(
    'negative',
    async ({ fixture, run, roundId, common, input }) => {
      await assertRejects({
        given: 'a bot debater and no explicit admission capacity',
        should: 'refuse the whole freeze without leaving a Round',
        actual: () => roomCommandOperations(common).executeRoomCommand(input),
        code: 'INFRASTRUCTURE',
      });
      assert({
        given: 'a refused bot freeze',
        should: 'roll back durable Round creation',
        actual: await fixture.count('rounds', 'id', roundId),
        expected: 0,
      });
      const operations = roomCommandOperations({
        ...common,
        botAdmission: testBotAdmission(run),
      });
      const first = await operations.executeRoomCommand(input);
      const replay = await operations.executeRoomCommand(input);
      assert({
        given: 'an accepted bot-debater freeze and exact replay',
        should: 'retain one Round, one reservation and one result identity',
        actual: [
          first.roundRef,
          replay.roundRef,
          replay.replayed,
          await fixture.count('usage_reservations', 'round_id', roundId),
        ],
        expected: [
          { id: roundId, status: 'active' },
          { id: roundId, status: 'active' },
          true,
          1,
        ],
      });
    },
  );
});

test('only a launch that seats a bot debater takes the bot-admission lock', async () => {
  const locksTaken = async (botRole: 'negative' | 'judge') => {
    let locks = 0;
    await withBotRoom(botRole, async ({ run, common, input }) => {
      const admission = testBotAdmission(run);
      await roomCommandOperations({
        ...common,
        botAdmission: {
          ...admission,
          lock: (tx) => {
            locks += 1;
            return admission.lock(tx);
          },
        },
      }).executeRoomCommand(input);
    });
    return locks;
  };
  assert({
    given: 'a launch with a bot debater and one whose only bot judges',
    should:
      'serialize only the bot-debater launch on the fleet bot-admission lock',
    actual: [await locksTaken('negative'), await locksTaken('judge')],
    expected: [1, 0],
  });
});

test('an included casual AI judge reserves its own use without bot admission or bot quota', async () => {
  await withBotRoom('judge', async ({ fixture, roundId, common, input }) => {
    const accepted =
      await roomCommandOperations(common).executeRoomCommand(input);
    assert({
      given:
        'an included casual AI judge with independent admission and no bot-debater capacity',
      should: 'freeze the Round with only an uncounted judge reservation',
      actual: [
        accepted.roundRef,
        await fixture.sql`select kind,state from usage_reservations where round_id=${roundId}`,
      ],
      expected: [
        { id: roundId, status: 'active' },
        [{ kind: 'casual_ai_judge', state: { kind: 'reserved' } }],
      ],
    });
  });
});

test('a Room whose stored status disagrees with its Round row is refused by a command, and stays as stored', async () => {
  await withBotRoom('judge', async ({ fixture, roomId, common, input }) => {
    // No writer produces this: Start round stores the status and the Round together.
    await fixture.sql`update rooms set status='started' where id=${roomId}`;
    await assertRejects({
      given: 'a started Room with no Round row, and a command on it',
      should:
        'refuse it as corruption rather than act on the status the read reconciled',
      actual: () =>
        roomCommandOperations(common).executeRoomCommand({
          ...input,
          commandId: createId(),
        }),
      code: 'INVARIANT',
    });
    const [stored] =
      (await fixture.sql`select status from rooms where id=${roomId}`) as {
        status: string;
      }[];
    assert({
      given: 'that refusal',
      should: 'leave the stored status as it was',
      actual: stored?.status,
      expected: 'started',
    });
  });
});

/**
 * The application's `bot-interjections` decision as the resolver makes it for
 * an override holder: open only on this account's own unexpired override in
 * the post-lock snapshot.
 */
const ownInterjectionOverride: ReleaseAdmission = {
  keys: ['bot-debates', 'bot-interjections'],
  decide: (snapshot, now) =>
    snapshot.kind === 'available' &&
    snapshot.flags.some(
      (fact) =>
        fact.key === 'bot-interjections' &&
        fact.override?.enabled === true &&
        fact.override.expiresAt > now,
    ),
};

/** The host's `bot-interjections` override, held only while `work` runs. */
const withInterjectionOverride = async (
  fixture: Parameters<Parameters<typeof withBoundedRound>[0]>[0],
  actorId: string,
  work: () => Promise<void>,
) => {
  const [{ user_id: userId }] =
    await fixture.sql`select user_id from actors where id=${actorId}`;
  const created =
    await fixture.sql`insert into release_flags (key, state, revision) values ('bot-interjections', 'default', 1) on conflict (key) do nothing returning key`;
  await fixture.sql`insert into flag_account_overrides (key, user_id, enabled, expires_at) values ('bot-interjections', ${userId}, true, clock_timestamp() + interval '1 hour')`;
  try {
    await work();
  } finally {
    await fixture.sql`delete from flag_account_overrides where key = 'bot-interjections' and user_id = ${userId}`;
    if (created.length > 0)
      await fixture.sql`delete from release_flags where key = 'bot-interjections' and not exists (select 1 from flag_account_overrides where key = 'bot-interjections')`;
  }
};

const frozenBotInterjections = async (
  fixture: Parameters<Parameters<typeof withBoundedRound>[0]>[0],
  roundId: string,
) => {
  const [row] =
    (await fixture.sql`select bot_interjections from rounds where id=${roundId}`) as {
      bot_interjections: boolean;
    }[];
  return row?.bot_interjections;
};

test('Start round records bot interjections for the charged host, and never refuses the launch (BOTI-6)', async () => {
  const launch = (overridden: boolean) => {
    let recorded: boolean | undefined;
    return withBotRoom(
      'negative',
      async ({ fixture, run, roundId, common, input }) => {
        const start = async () => {
          await roomCommandOperations({
            ...common,
            botAdmission: testBotAdmission(run),
          }).executeRoomCommand({
            ...input,
            botInterjectionRelease: ownInterjectionOverride,
          });
          recorded = await frozenBotInterjections(fixture, roundId);
        };
        if (overridden)
          await withInterjectionOverride(fixture, input.caller.actorId, start);
        else await start();
      },
      pointRules,
    ).then(() => recorded);
  };
  assert({
    given:
      'a bot debater under rules taking points, launched by a host with and without the bot-interjections override',
    should:
      'launch both Rounds, recording bot interjections on only for the host the release opens to',
    actual: [await launch(true), await launch(false)],
    expected: [true, false],
  });
});

test('a Round with no interjection to take, or no bot debater, records bot interjections off (BOTI-6)', async () => {
  const launch = (botRole: 'negative' | 'judge') => {
    let recorded: boolean | undefined;
    return withBotRoom(
      botRole,
      async ({ fixture, run, roundId, common, input }) =>
        withInterjectionOverride(fixture, input.caller.actorId, async () => {
          await roomCommandOperations({
            ...common,
            ...(botRole === 'negative'
              ? { botAdmission: testBotAdmission(run) }
              : {}),
          }).executeRoomCommand({
            ...input,
            botInterjectionRelease: ownInterjectionOverride,
          });
          recorded = await frozenBotInterjections(fixture, roundId);
        }),
    ).then(() => recorded);
  };
  assert({
    given:
      'a host holding the override, launching a bot debater under rules with no interjection and a Round whose only bot judges',
    should: 'record bot interjections off for both',
    actual: [await launch('negative'), await launch('judge')],
    expected: [false, false],
  });
});
