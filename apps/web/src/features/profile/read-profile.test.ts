import type { Identity } from '@daisy/auth';
import { assertRejects } from '@daisy/errors/testing';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  judgePanel,
  readOwnRecord,
  readProfile,
  type ProfileStore,
} from './read-profile';

setupRitewayBun();

const owner = { userId: 'u'.repeat(24), actorId: 'a'.repeat(24) };
const other = { userId: 'v'.repeat(24), actorId: 'b'.repeat(24) };
const roundId = 'r'.repeat(24);
const limiter = {
  consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
};
const row = {
  roundId,
  completedAt: '2026-10-26T12:00:00.000Z',
  resolution: 'This house would ban homework',
  visibility: 'public',
  outcome: { kind: 'winner', side: 'negative' },
  seat: { kind: 'side', side: 'affirmative', slot: 0 },
  forfeit: true,
  ladder: { style: 'freestyle', division: 'youth' },
  seats: [
    {
      seat: { kind: 'side', side: 'affirmative', slot: 0 },
      kind: 'human',
      label: 'debater-a',
      closed: false,
    },
    {
      seat: { kind: 'side', side: 'affirmative', slot: 1 },
      kind: 'human',
      label: 'teammate',
      closed: false,
    },
    {
      seat: { kind: 'side', side: 'negative', slot: 0 },
      kind: 'bot',
      label: 'Socrates',
      closed: false,
    },
    {
      seat: { kind: 'side', side: 'negative', slot: 1 },
      kind: 'human',
      label: 'gone-debater',
      closed: true,
    },
    {
      seat: { kind: 'judge', slot: 0 },
      kind: 'bot',
      label: 'Judge bot',
      closed: false,
    },
  ],
} as const;

const member = (who: typeof owner): Identity => ({
  state: 'member',
  username: 'viewer',
  principal: { kind: 'user', ...who },
});
const visitor: Identity = {
  state: 'anonymous',
  principal: { kind: 'anonymous' },
};
/** The account fact the database would read fresh for a caller. */
const accountOf = (
  who: typeof owner,
  overrides: Partial<{ member: boolean; erased: boolean }> = {},
) => ({
  userId: who.userId,
  actorId: who.actorId,
  member: true,
  beta: { state: 'approved' as const, revision: 1 },
  ageBand: 'adult' as const,
  restricted: false,
  erased: false,
  revision: 2,
  ...overrides,
});

/**
 * A store over the owner's profile that, like the database, reads the
 * caller's account in its snapshot and asks `decide` for the scope.
 */
const shown = {
  profileId: 'p'.repeat(24),
  displayName: 'Ada Byron',
  bio: 'Negative, always.',
  photoId: 'f'.repeat(24),
};

const storeFor = (
  found: boolean,
  account: ReturnType<typeof accountOf> | null = null,
  closed = false,
) => {
  const reads: unknown[] = [];
  const publicReads: string[] = [];
  const store: ProfileStore = {
    readPublicProfile: async (actorId) => {
      publicReads.push(actorId);
      return shown;
    },
    readMemberProfile: async (input) => {
      reads.push({
        caller: input.caller,
        before: input.before,
        limit: input.limit,
      });
      if (!found) return null;
      const scope = input.decide(
        owner.actorId,
        input.caller === null ? null : account,
      );
      return {
        member: {
          ...owner,
          username: 'debater-a',
          memberSince: '2026-09-01T00:00:00.000Z',
          closed,
        },
        scope,
        groups: [
          {
            status: 'completed',
            outcome: { kind: 'winner', side: 'affirmative' },
            seat: { kind: 'side', side: 'affirmative', slot: 0 },
            rounds: 2,
          },
          {
            status: 'completed',
            outcome: null,
            seat: { kind: 'side', side: 'negative', slot: 0 },
            rounds: 1,
          },
        ],
        rows: [row],
        nextBefore: roundId,
      };
    },
  };
  return { store, reads, publicReads };
};

const profileFor = (
  identity: Identity,
  account: ReturnType<typeof accountOf> | null = null,
  query: { before?: string } = {},
) => {
  const { store, reads } = storeFor(true, account);
  return readProfile(
    { store, limiter, wearsPremiumMark: async () => false },
    { identity, username: 'debater-a', query, now: '2026-11-02T00:00:00.000Z' },
  ).then((profile) => ({ profile, reads }));
};

describe('readProfile', () => {
  test('a visitor', async () => {
    const { profile, reads } = await profileFor(visitor);
    assert({
      given: 'a visitor and a member with a forfeited loss against a team',
      should:
        'read with no caller in the public scope, tally the record and list the opposing seats from the member’s side',
      actual: {
        me: profile?.me,
        record: profile?.record,
        reads,
        entry: profile?.history[0],
        nextBefore: profile?.nextBefore,
      },
      expected: {
        me: false,
        record: { wins: 2, losses: 0 },
        reads: [{ caller: null, before: null, limit: 20 }],
        entry: {
          roundId,
          completedAt: row.completedAt,
          resolution: row.resolution,
          side: 'affirmative',
          opponents: [
            { kind: 'bot', label: 'Socrates', closed: false },
            { kind: 'human', label: 'gone-debater', closed: true },
          ],
          result: 'loss',
          forfeit: true,
          judges: 'ai',
          visibility: 'public',
          ladder: { style: 'freestyle', division: 'youth' },
        },
        nextBefore: roundId,
      },
    });
  });

  test('the public profile', async () => {
    const live = await profileFor(visitor);
    const closed = storeFor(true, null, true);
    const gone = await readProfile(
      { store: closed.store, limiter, wearsPremiumMark: async () => false },
      {
        identity: visitor,
        username: 'debater-a',
        query: {},
        now: '2026-11-02T00:00:00.000Z',
      },
    );
    assert({
      given:
        'a live member with a display name, bio and photo, then a closed one',
      should:
        'show what the live member chose, and read nothing public for the closed account',
      actual: [live.profile?.shown, gone?.shown, closed.publicReads],
      expected: [
        shown,
        { profileId: null, displayName: null, bio: null, photoId: null },
        [],
      ],
    });
  });

  test('the Premium mark', async () => {
    const at = (
      closed: boolean,
      wearsPremiumMark: (userId: string) => Promise<boolean>,
    ) =>
      readProfile(
        {
          store: storeFor(true, null, closed).store,
          limiter,
          wearsPremiumMark,
        },
        {
          identity: visitor,
          username: 'debater-a',
          query: {},
          now: '2026-11-02T00:00:00.000Z',
        },
      ).then((profile) => profile?.premium);
    assert({
      given:
        'a holder, a member who is not, a holder whose account closed, and a read that fails',
      should: 'mark only the live holder, asking by the member’s user id',
      actual: [
        await at(false, async (userId) => userId === owner.userId),
        await at(false, async () => false),
        await at(true, async () => true),
        await at(false, async () => Promise.reject(new Error('unavailable'))),
      ],
      expected: [true, false, false, false],
    });
  });

  test('a failed public read still shows the record', async () => {
    const { store } = storeFor(true);
    const failing: ProfileStore = {
      ...store,
      readPublicProfile: async () => {
        throw new Error('pool exhausted');
      },
    };
    const profile = await readProfile(
      { store: failing, limiter, wearsPremiumMark: async () => false },
      {
        identity: visitor,
        username: 'debater-a',
        query: {},
        now: '2026-11-02T00:00:00.000Z',
      },
    );
    assert({
      given: 'a live member whose display name, bio and photo cannot be read',
      should:
        'show the username and record with nothing public, not fail the page',
      actual: [profile?.username, profile?.shown],
      expected: [
        'debater-a',
        { profileId: null, displayName: null, bio: null, photoId: null },
      ],
    });
  });

  test('the owner, paging back', async () => {
    const { profile, reads } = await profileFor(
      member(owner),
      accountOf(owner),
      { before: roundId },
    );
    assert({
      given: 'the signed-in owner whose fresh account is current',
      should: 'pass the caller and cursor, and read in the owner’s scope',
      actual: [profile?.me, reads],
      expected: [true, [{ caller: owner, before: roundId, limit: 20 }]],
    });
  });

  test('scopes other than the owner’s', async () => {
    const results = await Promise.all([
      profileFor(member(other), accountOf(other)),
      profileFor(member(owner), accountOf(owner, { member: false })),
      profileFor(member(owner), accountOf(owner, { erased: true })),
      profileFor(member(owner), null),
    ]);
    assert({
      given:
        'another member, and the owner whose fresh account is provisional, erased or gone',
      should: 'read each in the public scope',
      actual: results.map(({ profile }) => profile?.me),
      expected: [false, false, false, false],
    });
  });

  test('refusals', async () => {
    const { store, reads } = storeFor(true);
    await assertRejects({
      given: 'an unreadable session',
      should: 'refuse as an outage before any read',
      actual: () =>
        readProfile(
          { store, limiter, wearsPremiumMark: async () => false },
          {
            now: '2026-11-02T00:00:00.000Z',
            identity: {
              state: 'unavailable',
              principal: { kind: 'anonymous' },
            },
            username: 'debater-a',
            query: {},
          },
        ),
      code: 'INFRASTRUCTURE',
    });
    const missing = storeFor(false);
    assert({
      given: 'the unreadable session, then a name with no live member',
      should: 'have read nothing, then answer null',
      actual: [
        reads.length,
        await readProfile(
          {
            store: missing.store,
            limiter,
            wearsPremiumMark: async () => false,
          },
          {
            now: '2026-11-02T00:00:00.000Z',
            identity: visitor,
            username: 'nobody',
            query: {},
          },
        ),
      ],
      expected: [0, null],
    });
  });
});

describe('judgePanel', () => {
  test('who ruled', () => {
    const seat = (side: string, kind: 'human' | 'bot') => ({
      seat:
        side === 'judge'
          ? ({ kind: 'judge', slot: 0 } as const)
          : ({ kind: 'side', side, slot: 0 } as const),
      kind,
    });
    assert({
      given: 'no judges, AI judges, human judges, and both',
      should: 'name the panel, ignoring debater seats',
      actual: [
        judgePanel([seat('affirmative', 'bot')]),
        judgePanel([seat('judge', 'bot'), seat('negative', 'human')]),
        judgePanel([seat('judge', 'human'), seat('affirmative', 'bot')]),
        judgePanel([seat('judge', 'human'), seat('judge', 'bot')]),
      ],
      expected: ['none', 'ai', 'human', 'mixed'],
    });
  });
});

test('profile budget refusals precede every durable profile read', async () => {
  for (const [decision, code] of [
    [{ allowed: false, retryAfterSeconds: 60 }, 'RATE_LIMIT'],
    [null, 'INFRASTRUCTURE'],
  ] as const) {
    const { store, reads } = storeFor(true);
    await assertRejects({
      given:
        'an anonymous server-render request with a denied or broken budget',
      should: 'fail closed before profile database access',
      actual: () =>
        readProfile(
          {
            store,
            limiter: { consume: async () => decision! },
            wearsPremiumMark: async () => false,
          },
          {
            identity: visitor,
            username: 'debater-a',
            query: {},
            now: '2026-11-02T00:00:00.000Z',
          },
        ),
      code,
    });
    assert({
      given: 'the refused server render',
      should: 'perform no database reads',
      actual: reads.length,
      expected: 0,
    });
  }
});

test('profile read budgets cannot be split by username or history cursor', async () => {
  const { store } = storeFor(true);
  const budgets: unknown[] = [];
  const budget = {
    consume: async (
      key: string,
      rule: { max: number; windowSeconds: number },
    ) => {
      budgets.push([key, rule]);
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
  for (const username of ['debater-a', 'different-member'])
    await readProfile(
      { store, limiter: budget, wearsPremiumMark: async () => false },
      {
        now: '2026-11-02T00:00:00.000Z',
        identity: visitor,
        username,
        query: { before: roundId },
        clientId: 'trusted-client',
      },
    );
  assert({
    given: 'two anonymous reads across names and cursor pages',
    should: 'share both client and global database budgets',
    actual: budgets,
    expected: [0, 1].flatMap(() => [
      ['profile:read:client:trusted-client', { max: 60, windowSeconds: 60 }],
      ['profile:read:global', { max: 600, windowSeconds: 60 }],
    ]),
  });
});

describe('readOwnRecord', () => {
  /** The owner's record store, answering with `rows` in the scope `decide` chose. */
  const recordStore = (
    rows: readonly unknown[] | null,
    account: ReturnType<typeof accountOf> | null,
  ): Pick<ProfileStore, 'readMemberProfile'> => ({
    readMemberProfile: async (input) => {
      if (rows === null) return null;
      const base = await storeFor(true, account).store.readMemberProfile(input);
      return base && { ...base, rows: rows as typeof base.rows };
    },
  });
  const read = (
    rows: readonly unknown[] | null,
    account: ReturnType<typeof accountOf> | null,
    caller = owner,
  ) =>
    readOwnRecord(
      { store: recordStore(rows, account) },
      { caller, username: 'debater-a', now: '2026-10-27T12:00:00.000Z' },
    );
  const speakerRow = {
    ...row,
    seat: { kind: 'speaker', slot: 0 },
    seats: [
      {
        seat: { kind: 'speaker', slot: 0 },
        kind: 'human',
        label: 'debater-a',
        closed: false,
      },
    ],
  };

  test('the owner’s newest Round and whether they have finished any', async () => {
    assert({
      given:
        'the owner with a sided Round, with none, and with an unsided speaker Round newest',
      should:
        'name the newest Round with its result, say a newcomer has finished none, and count a speaker Round without naming it',
      actual: [
        await read([row], accountOf(owner)),
        await read([], accountOf(owner)),
        await read([speakerRow], accountOf(owner)),
      ],
      expected: [
        {
          latest: {
            roundId,
            completedAt: row.completedAt,
            resolution: row.resolution,
            result: 'loss',
          },
          finishedAny: true,
        },
        { latest: null, finishedAny: false },
        { latest: null, finishedAny: true },
      ],
    });
  });

  test('only the owner’s own record', async () => {
    assert({
      given: 'another member reading, and a name no member holds',
      should: 'read nothing for either',
      actual: [
        await read([row], accountOf(other), other),
        await read(null, accountOf(owner)),
      ],
      expected: [null, null],
    });
  });
});
