import { noLinkedAdults } from '../spectating/linked-adults';
import { fixedIds } from '@daisy/clock';
import { refuseCapacity } from '@daisy/db/testing';
import { createAppError } from '@daisy/errors';
import type { RoomCreate } from '@daisy/protocol/room-contract';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createRoomRuntimeOperations, type Store } from './operations';
import {
  account,
  caller,
  makeOperations,
  now,
  state,
} from './operations.test-support';
import { freestyleFacts } from './catalog-sources.test-support';
import { seatedListingEntry } from '../rooms/assembly.test-support';

setupRitewayBun();

test('Room runtime reads resolve catalog, cast and collection projections from injected sources', async () => {
  const { operations } = makeOperations();
  const [choices, cast, rooms] = await Promise.all([
    operations.catalog(caller),
    operations.castChoices(caller),
    operations.list(caller, { pageSize: 20, q: '' }),
  ]);
  assert({
    given: 'the pinned catalog, bot roster and visible Room sources',
    should:
      'project legal defaults, withhold human cast entries, and return only lightweight discovery metadata',
    actual: {
      catalog: choices.choices.map((choice) => [
        choice.formatId,
        choice.role,
        choice.family,
        choice.preset.version,
      ]),
      cast: cast.map(({ actorId, eligible, persona, difficulty }) => [
        actorId,
        eligible,
        persona ?? null,
        difficulty ?? null,
      ]),
      rooms: rooms.rooms.map(({ id, seated }) => [id, seated]),
    },
    expected: {
      catalog: [
        ['freestyle', 'standard', null, 1],
        ['proof-template', 'template', 'other', 2],
      ],
      cast: [
        ['b4n6p8r2t4v6x8z1k3b5c7d9', false, 'A practice opponent', 'beginner'],
      ],
      rooms: [[state.id, true]],
    },
  });
});

test('discovery ratings use one release clock and respect judge blinding across pools', async () => {
  const entry = seatedListingEntry({ ...state, status: 'assembling' });
  const active = {
    lobbyId: entry.lobbyId,
    ladderId: 'freestyle',
    seasonId: 'current',
  };
  const frozen = { ...active, seasonId: 'previous' };
  const blindedHost = 'k'.repeat(24);
  const calls: unknown[] = [];
  const { operations } = makeOperations({
    listRoomPage: async () => ({
      rooms: [
        { ...entry, competitionType: 'ranked', hostRatingPool: active },
        { ...entry, competitionType: 'ranked', hostRatingPool: frozen },
        {
          ...entry,
          competitionType: 'ranked',
          hostRatingPool: frozen,
          hostActorId: blindedHost,
        },
      ],
      nextCursor: null,
      retry: false,
    }),
    readRatingBlindings: async () => [blindedHost],
    readMemberCardRatings: async (actors, clock, _publish, pool) => {
      calls.push([actors, clock.now, pool?.seasonId]);
      return actors.map((actorId) => ({
        actorId,
        ladder: 'freestyle',
        lobbyId: active.lobbyId,
        ladderId: active.ladderId,
        division: 'open',
        rating: pool?.seasonId === 'current' ? 1533 : 1622,
        deviation: 100,
        volatility: 0.06,
        lastRatedAt: null,
      }));
    },
  });
  const page = await operations.list(caller, { pageSize: 20, q: '' });
  assert({
    given:
      'one visible host in two season pools and a host whose rating is blinded',
    should:
      'use the database clock, keep standings isolated by season and withhold the blinded rating',
    actual: [page.rooms.map(({ hostRating }) => hostRating), calls],
    expected: [
      [1533, 1622, null],
      [
        [[entry.hostActorId], now, 'current'],
        [[entry.hostActorId], now, 'previous'],
      ],
    ],
  });
});

test('a seated bot answers its own seat availability', async () => {
  const seated = {
    ...state,
    participants: [
      {
        ...state.participants[0]!,
        kind: 'bot' as const,
        role: 'negative' as const,
      },
    ],
  };
  const eligibleWith = async (aiSeats: { debater: boolean; judge: boolean }) =>
    (
      await makeOperations(
        {
          readRoomAssemblyFacts: async () => ({
            state: seated,
            drawSeed: null,
          }),
        } as never,
        aiSeats,
      ).operations.view(caller, state.id)
    ).participants.map((participant) => participant.eligible);
  assert({
    given: 'a bot debater seat where only the judge can run, then the reverse',
    should: 'mark it ineligible, then eligible',
    actual: [
      await eligibleWith({ debater: false, judge: true }),
      await eligibleWith({ debater: true, judge: false }),
    ],
    expected: [[false], [true]],
  });
});

test('a seat rating the social lane refuses for now leaves the Room readable', async () => {
  const read = (ratings: () => Promise<never>) =>
    makeOperations({ readMemberCardRatings: ratings } as never).operations.view(
      caller,
      state.id,
    );
  const view = await read(() =>
    Promise.reject(refuseCapacity({ lane: 'social', reason: 'expired' })),
  );
  assert({
    given: 'a Room whose seated human rating read the social lane refused',
    should: 'read the Room with that seat carrying no rating',
    actual: [view.id, view.participants.map((p) => 'rating' in p && p.rating)],
    expected: [state.id, state.participants.map(() => null)],
  });
  let failed = false;
  await read(() => Promise.reject(new Error('query failed'))).catch(() => {
    failed = true;
  });
  assert({
    given: 'a ratings read that failed for any other reason',
    should: 'still fail the Room read',
    actual: failed,
    expected: true,
  });
});

test('Room runtime distinguishes Redis consent loss', async () => {
  const base = makeOperations();
  const withUnavailableRedis = createRoomRuntimeOperations({
    linkedAdults: noLinkedAdults,
    store: base.store,
    redis: {
      setRoomConsent: async () => undefined,
      readRoomConsent: async () => {
        throw new Error('Redis unavailable');
      },
    } as never,
    ids: fixedIds(['c6n6p8r2t4v6x8z1k3b5c7d9']),
    consentTtlMs: () => 60_000,
    aiSeats: () => ({ debater: true, judge: true }),
    botDebatesReleased: async () => true,
    botRelease: { keys: ['bot-debates'], decide: () => true },
    botInterjectionRelease: {
      keys: ['bot-debates', 'bot-interjections'],
      decide: () => false,
    },
    betaGrantsPremium: true,
    entropy: () => '01'.repeat(32),
  });
  const view = await withUnavailableRedis.view(caller, state.id);
  assert({
    given: 'unavailable ephemeral readiness',
    should: 'mark readiness unavailable',
    actual: view.readiness.available,
    expected: false,
  });
});

test('Room creation pins resolved rules and replays the accepted receipt before rereading mutable catalog', async () => {
  const body: RoomCreate = {
    commandId: 'c7n6p8r2t4v6x8z1k3b5c7d9',
    title: 'A persisted casual room',
    resolution: { kind: 'strike' },
    visibility: 'public',
    selection: {
      kind: 'catalog',
      formatId: 'freestyle',
      formatVersion: 1,
      presetVersion: 1,
      competitionType: 'casual',
    },
  };
  const first = makeOperations();
  const created = await first.operations.create(caller, body);
  const firstRound = first.createInput()?.room.rules;
  let catalogReads = 0;
  const replay = createRoomRuntimeOperations({
    linkedAdults: noLinkedAdults,
    store: {
      readRoomCreateReceipt: async ({
        authorize,
      }: Parameters<Store['readRoomCreateReceipt']>[0]) => {
        if (!authorize(account)) throw createAppError('AUTHORIZATION');
        return {
          commandId: body.commandId,
          roomId: state.id,
          resultingVersion: 1,
          roundRef: null,
          replayed: true,
        };
      },
      listRoomCatalogSources: async () => {
        catalogReads++;
        return [];
      },
      readRoomAssembly: async () => state,
      readRoomAssemblyFacts: async () => ({ state, drawSeed: null }),
      readRoomInvitations: async () => [],
      databaseNow: async () => now,
      readOwnEntitlementGrants: async () => [],
      readOwnCasualJudgeAllowance: async () => ({
        kind: 'refuse',
        reason: 'free-limit-reached',
      }),
      readMemberCardRatings: async () => [],
      readRatingBlindings: async () => [],
    } as unknown as Store,
    redis: {
      setRoomConsent: async () => undefined,
      readRoomConsent: async () => [{ actorId: caller.actorId, ttlMs: 60000 }],
    } as never,
    ids: fixedIds(['c8n6p8r2t4v6x8z1k3b5c7d9']),
    consentTtlMs: () => 60_000,
    aiSeats: () => ({ debater: true, judge: true }),
    botDebatesReleased: async () => true,
    botRelease: { keys: ['bot-debates'], decide: () => true },
    botInterjectionRelease: {
      keys: ['bot-debates', 'bot-interjections'],
      decide: () => false,
    },
    betaGrantsPremium: true,
    entropy: () => '01'.repeat(32),
  });
  const replayed = await replay.create(caller, body);
  assert({
    given: 'a one-on-one catalog command with one accepted creation receipt',
    should:
      'freeze compiler-resolved judge rules and replay without consulting changed catalog rows',
    actual: {
      launchedRoomId: created.receipt.roomId,
      frozenSeats: firstRound?.seats,
      frozenSegments: firstRound?.segments.map(({ key }) => key),
      replayed: replayed.receipt.replayed,
      catalogReads,
    },
    expected: {
      launchedRoomId: state.id,
      frozenSeats: {
        sides: { affirmative: 1, negative: 1 },
        speakers: 0,
        judges: 1,
        moderators: 0,
      },
      frozenSegments: ['AC', 'CX1', 'NC', 'CX2', '1AR', 'NR', '2AR'],
      replayed: true,
      catalogReads: 0,
    },
  });
});

test('a Train practice holds its creator from create; any other Room holds only its seats (decision 75, TAB-6.16)', async () => {
  const create = async (practice: boolean) => {
    const run = makeOperations({}, false);
    await run.operations.create(caller, {
      commandId: 'c9n6p8r2t4v6x8z1k3b5c7d9',
      title: 'A practice room',
      resolution: { kind: 'strike' },
      visibility: 'public',
      selection: {
        kind: 'catalog',
        formatId: 'freestyle',
        formatVersion: 1,
        presetVersion: 1,
        competitionType: 'casual',
      },
      ...(practice ? { practice: true as const } : {}),
    });
    const input = run.createInput();
    return { members: input?.membersOf([]), holdsHost: input?.room.holdsHost };
  };
  assert({
    given: 'a Train practice create, then an ordinary create, seating nobody',
    should:
      'hold the practice creator and store that the Room holds its host, so a second Start practice returns to it; hold no seatless host otherwise',
    actual: [await create(true), await create(false)],
    expected: [
      { members: [caller.actorId], holdsHost: true },
      { members: [], holdsHost: false },
    ],
  });
});

test('Room creation hands the initial cast to the create transaction through the assign-seat authority (train-room)', async () => {
  const botActorId = 'b4n6p8r2t4v6x8z1k3b5c7d9';
  const botTarget = {
    actorId: botActorId,
    kind: 'bot' as const,
    label: 'Practice bot',
    eligible: true,
    aiRole: 'debater' as const,
    ageBand: null,
  };
  const create = async (
    cast: RoomCreate['cast'],
    aiSeats: boolean | { debater: boolean; judge: boolean } = false,
  ) => {
    const run = makeOperations({}, aiSeats);
    const error = await run.operations
      .create(caller, {
        commandId: 'c9n6p8r2t4v6x8z1k3b5c7d9',
        title: 'A practice room',
        resolution: { kind: 'strike' },
        visibility: 'public',
        selection: {
          kind: 'catalog',
          formatId: 'freestyle',
          formatVersion: 1,
          presetVersion: 1,
          competitionType: 'casual',
        },
        cast,
      })
      .then(
        () => null,
        (error: unknown) => (error as { code?: string }).code ?? null,
      );
    return { run, error };
  };
  const { run } = await create(
    [
      {
        actorId: botActorId,
        seat: { kind: 'side', side: 'negative', slot: 0 } as const,
      },
    ],
    true,
  );
  const cast = run.createInput()?.cast;
  const seat = cast?.seats[0];
  const accepted =
    seat &&
    cast?.apply({ ...state, participants: [] }, seat, botTarget, now, false);
  const refused =
    seat && cast?.apply({ ...state, participants: [] }, seat, null, now, false);
  const wrongSeat =
    seat &&
    cast?.apply(
      { ...state, participants: [] },
      seat,
      {
        ...botTarget,
        aiRole: 'judge',
        ageBand: null,
      },
      now,
      false,
    );
  assert({
    given: 'a create casting an eligible bot debater at negative',
    should:
      'pass the seat with its identities to the transaction, seat it through assign-seat, and refuse a missing or wrong-seat actor',
    actual: {
      seats: seat && [seat.actorId, seat.seat],
      identities: seat ? [seat.commandId, seat.participantId] : null,
      seated:
        accepted?.ok === true
          ? accepted.mutation.state.participants.map((p) => [
              p.actorId,
              p.seat,
              p.eligible,
            ])
          : accepted,
      version: accepted?.ok === true ? accepted.mutation.state.version : null,
      members: accepted?.ok === true ? accepted.mutation.members : null,
      missing: refused && !refused.ok ? refused.refusal : null,
      wrongSeat: wrongSeat && !wrongSeat.ok ? wrongSeat.refusal : null,
    },
    expected: {
      seats: [botActorId, { kind: 'side', side: 'negative', slot: 0 }],
      identities: ['c5n6p8r2t4v6x8z1k3b5c7d9', 'r5n6p8r2t4v6x8z1k3b5c7d9'],
      seated: [[botActorId, { kind: 'side', side: 'negative', slot: 0 }, true]],
      version: 2,
      // The host holds no seat, so the Room does not hold them (TAB-6.16).
      members: [],
      missing: 'actor-ineligible',
      wrongSeat: 'actor-ineligible',
    },
  });
  const unavailable = await create([
    {
      actorId: botActorId,
      seat: { kind: 'side', side: 'negative', slot: 0 } as const,
    },
  ]);
  const unavailableSeat = unavailable.run.createInput()?.cast?.seats[0];
  const unavailableOutcome =
    unavailableSeat &&
    unavailable.run
      .createInput()
      ?.cast?.apply(
        { ...state, participants: [] },
        unavailableSeat,
        botTarget,
        now,
        false,
      );
  assert({
    given: 'a direct create request while the provider is unavailable',
    should: 'apply the same bot-availability refusal as assign-seat',
    actual:
      unavailableOutcome && !unavailableOutcome.ok
        ? unavailableOutcome.refusal
        : 'accepted',
    expected: 'actor-ineligible',
  });
  const { run: duplicate, error: duplicateError } = await create([
    {
      actorId: botActorId,
      seat: { kind: 'side', side: 'negative', slot: 0 } as const,
    },
    {
      actorId: botActorId,
      seat: { kind: 'side', side: 'affirmative', slot: 0 } as const,
    },
  ]);
  assert({
    given: 'a cast seating one actor twice',
    should:
      'refuse the whole create before the transaction and pass it nothing',
    actual: [duplicate.createInput(), duplicateError],
    expected: [null, 'CONFLICT'],
  });
  const seatedWith = async (aiSeats: { debater: boolean; judge: boolean }) => {
    const split = await create(
      [
        {
          actorId: botActorId,
          seat: { kind: 'side', side: 'negative', slot: 0 } as const,
        },
      ],
      aiSeats,
    );
    const input = split.run.createInput()?.cast;
    const debater = input?.seats[0];
    return debater
      ? input?.apply(
          { ...state, participants: [] },
          debater,
          botTarget,
          now,
          false,
        ).ok
      : null;
  };
  assert({
    given: 'a bot debater cast where only the other seat, or this one, can run',
    should: 'seat it only where the debater seat can run',
    actual: [
      await seatedWith({ debater: false, judge: true }),
      await seatedWith({ debater: true, judge: false }),
    ],
    expected: [false, true],
  });
});

test('Room creation decides catalog selections through the one policy (FMT-1)', async () => {
  const create = (selection: RoomCreate['selection']) => {
    const run = makeOperations();
    return run.operations
      .create(caller, {
        commandId: 'c8n6p8r2t4v6x8z1k3b5c7d9',
        title: 'Policy room',
        resolution: { kind: 'strike' },
        visibility: 'public',
        selection,
      })
      .then(
        () => run.createInput()?.room,
        (error: unknown) => (error as { code?: string }).code,
      );
  };
  const accepted = await create({
    kind: 'catalog',
    formatId: 'freestyle',
    formatVersion: 1,
    presetVersion: 1,
    competitionType: 'casual',
  });
  assert({
    given: 'the current preset of a catalog standard',
    should:
      'create a casual room on the preset config with the selection as its basis and no ranked pin',
    actual: typeof accepted === 'object' && {
      basis: accepted.basis,
      presetVersion: accepted.presetVersion,
      config: accepted.config,
    },
    expected: {
      basis: { formatId: 'freestyle', presetVersion: 1 },
      presetVersion: null,
      config: freestyleFacts.preset.config,
    },
  });
  assert({
    given: 'a forged preset, and ranked play on an ineligible preset',
    should: 'refuse both before any write',
    actual: [
      await create({
        kind: 'catalog',
        formatId: 'freestyle',
        formatVersion: 1,
        presetVersion: 9,
        competitionType: 'casual',
      }),
      await create({
        kind: 'ranked',
        formatId: 'freestyle',
        formatVersion: 1,
        presetVersion: 1,
      }),
    ],
    expected: ['VALIDATION', 'VALIDATION'],
  });
});

test('Room creation asks the create transaction to recheck its catalog selection (PR #472 review)', async () => {
  const run = makeOperations();
  await run.operations.create(caller, {
    commandId: 'c8n6p8r2t4v6x8z1k3b5c7d9',
    title: 'Policy room',
    resolution: { kind: 'strike' },
    visibility: 'public',
    selection: {
      kind: 'catalog',
      formatId: 'freestyle',
      formatVersion: 1,
      presetVersion: 1,
      competitionType: 'casual',
    },
  });
  const recheck = run.createInput()?.selection;
  assert({
    given: 'a catalog create, then the facts as the transaction reads them',
    should:
      'name the tuple and admit only facts the policy still accepts as decided',
    actual: recheck && {
      tuple: recheck.tuple,
      unchanged: recheck.admits(freestyleFacts),
      superseded: recheck.admits({
        ...freestyleFacts,
        preset: { ...freestyleFacts.preset, current: false },
      }),
      gone: recheck.admits(null),
    },
    expected: {
      tuple: { formatId: 'freestyle', formatVersion: 1, presetVersion: 1 },
      unchanged: true,
      superseded: false,
      gone: false,
    },
  });
});

test('a create seating the AI judge consumes its fresh allowance decision (BILL-11)', async () => {
  const botActorId = 'j5n6p8r2t4v6x8z1k3b5c7d9';
  const judgeTarget = {
    actorId: botActorId,
    kind: 'bot' as const,
    label: 'AI judge',
    eligible: true,
    aiRole: 'judge' as const,
    ageBand: null,
  };
  const run = makeOperations({}, true);
  await run.operations
    .create(caller, {
      commandId: 'c9n6p8r2t4v6x8z1k3b5c7d9',
      title: 'A casual room',
      resolution: { kind: 'strike' },
      visibility: 'public',
      selection: {
        kind: 'catalog',
        formatId: 'freestyle',
        formatVersion: 1,
        presetVersion: 1,
        competitionType: 'casual',
      },
      cast: [
        { actorId: botActorId, seat: { kind: 'judge', slot: 0 } as const },
      ],
    })
    .catch(() => null);
  const cast = run.createInput()?.cast;
  const seat = cast?.seats[0];
  const room = {
    ...state,
    participants: [],
    competitionType: 'casual' as const,
    rules: { ...state.rules, seats: { ...state.rules.seats, judges: 1 } },
  };
  const outcome = (admitted: boolean) => {
    const result = seat && cast?.apply(room, seat, judgeTarget, now, admitted);
    return result?.ok ? 'seated' : result?.refusal;
  };
  assert({
    given: 'a casual create with a fresh allowance admission or refusal',
    should: 'seat the AI judge only on admission',
    actual: [outcome(true), outcome(false)],
    expected: ['seated', 'ai-judge-premium'],
  });
});

test('each AI seat answers its own availability', async () => {
  const eligibleCast = async (seats: { debater: boolean; judge: boolean }) =>
    (await makeOperations({}, seats).operations.castChoices(caller)).map(
      (choice) => choice.eligible,
    );
  assert({
    given: 'a roster bot debater where only the judge seat can run',
    should: 'leave it unoffered',
    actual: await eligibleCast({ debater: false, judge: true }),
    expected: [false],
  });
  assert({
    given: 'a roster bot debater where only the debater seat can run',
    should: 'offer it',
    actual: await eligibleCast({ debater: true, judge: false }),
    expected: [true],
  });
});
