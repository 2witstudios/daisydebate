import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { assertRejects } from '@daisy/errors/testing';
import {
  ADMITTED_AGE_BANDS,
  type AuthorizationPrincipal,
} from '@daisy/auth/authorization';
import {
  decodePeopleListCursor,
  encodePeopleListCursor,
  readPeopleList,
  PEOPLE_PAGE,
  type PeopleListDependencies,
} from './people-list';

setupRitewayBun();

const me = 'a'.repeat(24);
const ada = 'b'.repeat(24);
const bea = 'c'.repeat(24);
const member = {
  kind: 'user',
  userId: 'u'.repeat(24),
  actorId: me,
  sessionId: 's'.repeat(24),
} as unknown as AuthorizationPrincipal;

const row = (actorId: string, username: string, overrides = {}) => ({
  actorId,
  username,
  chosen: 'online' as const,
  placement: null,
  friend: false,
  online: true,
  requesterActorId: null,
  friendshipState: null,
  division: null,
  challengeModes: [],
  ...overrides,
});

const deps = (
  overrides: Partial<PeopleListDependencies> = {},
): PeopleListDependencies => ({
  now: () => '2026-11-02T00:00:00.000Z',
  limit: async () => {},
  onlineActorIds: async () => [me, ada, bea],
  listedMembers: async () => 3,
  activity: async () =>
    new Map([
      [me, 'active' as const],
      [ada, 'active' as const],
      [bea, 'idle' as const],
    ]),
  page: async () => ({
    rows: [
      row(ada, 'ada', {
        friend: true,
        friendshipState: 'accepted',
        division: 'youth',
      }),
      row(bea, 'bea', { division: 'open' }),
    ],
    counts: { everyone: 2, friends: 1, online: 2 },
    self: { chosen: 'busy', placement: null },
  }),
  cards: async () => ({ ratings: [], records: [] }),
  blinded: async () => [],
  profiles: async () => new Map(),
  ...overrides,
});

const read = (overrides: Partial<PeopleListDependencies> = {}) =>
  readPeopleList(
    member,
    { filter: 'all', query: null, cursor: undefined },
    deps(overrides),
  );

describe('readPeopleList', () => {
  test('each row carries its status, relation and the viewer’s own status', async () => {
    const list = await read();
    assert({
      given: 'a friend online, a stranger idle, and a viewer who chose Busy',
      should: 'show online and away, name the friend, and report Busy for self',
      actual: {
        rows: list.people.map((m) => [m.username, m.status, m.relation]),
        self: list.self,
        counts: list.counts,
      },
      expected: {
        rows: [
          ['ada', 'online', 'friends'],
          ['bea', 'away', 'none'],
        ],
        self: 'busy',
        counts: { everyone: 2, friends: 1, online: 2 },
      },
    });
  });

  test('each row carries what its member chose to show, from one read', async () => {
    const asked: (readonly string[])[] = [];
    const photoId = 'f'.repeat(24);
    const list = await read({
      profiles: async (actorIds) => {
        asked.push(actorIds);
        return new Map([[ada, { displayName: 'Ada Byron', photoId }]]);
      },
    });
    assert({
      given: 'a page where one member set a display name and photo',
      should:
        'read every row’s profile in one call, show it on that row and nothing on the other',
      actual: {
        asked,
        rows: list.people.map((m) => [m.username, m.displayName, m.photoId]),
      },
      expected: {
        asked: [[ada, bea]],
        rows: [
          ['ada', 'Ada Byron', photoId],
          ['bea', null, null],
        ],
      },
    });
  });

  test('the read takes its age rule from the one admission rule', async () => {
    const seen: unknown[] = [];
    const base = deps();
    await read({
      page: (scope, input) => {
        seen.push(input.admittedAgeBands);
        return base.page(scope, input);
      },
    });
    assert({
      given: 'a read of the list',
      should: 'ask for exactly the bands the account floor admits',
      actual: seen,
      expected: [ADMITTED_AGE_BANDS],
    });
  });

  test('the list is counted from the shared total, never per poll (ISSUE-1595)', async () => {
    const seen: number[] = [];
    const base = deps();
    await read({
      listedMembers: async () => 10_000,
      page: (scope, input) => {
        seen.push(input.listedMembers);
        return base.page(scope, input);
      },
    });
    assert({
      given: 'a shared count of 10,000 listed members',
      should: 'hand that count to the page read',
      actual: seen,
      expected: [10_000],
    });
  });

  test('an offline member stays on the list', async () => {
    const list = await read({
      activity: async () => new Map([[me, 'active' as const]]),
      page: async () => ({
        rows: [
          row(ada, 'ada', { online: false }),
          row(bea, 'bea', { online: false, chosen: 'appearing_offline' }),
        ],
        counts: { everyone: 2, friends: 0, online: 0 },
        self: { chosen: 'online', placement: null },
      }),
    });
    assert({
      given: 'a member with no lease and one appearing offline',
      should: 'list both as offline, with nothing telling them apart',
      actual: list.people.map((m) => [m.username, m.status]),
      expected: [
        ['ada', 'offline'],
        ['bea', 'offline'],
      ],
    });
  });

  test('being in a Round or a room shows on its own', async () => {
    const list = await read({
      page: async () => ({
        rows: [
          row(ada, 'ada', { placement: 'round' }),
          row(bea, 'bea', { placement: 'room', chosen: 'busy' }),
        ],
        counts: { everyone: 2, friends: 0, online: 2 },
        self: { chosen: 'online', placement: 'room' },
      }),
    });
    assert({
      given: 'one member in a Round and one in a room who chose Busy',
      should: 'show each placement, for the viewer too',
      actual: [list.people.map((m) => m.status), list.self],
      expected: [['round', 'room'], 'room'],
    });
  });

  test('a lease that lapsed since the scan reads as offline', async () => {
    const list = await read({
      activity: async () =>
        new Map([
          [me, 'active' as const],
          [ada, null],
          [bea, 'active' as const],
        ]),
    });
    assert({
      given: 'a member whose lease went between the two reads',
      should: 'keep them on the page as offline',
      actual: list.people.map((m) => [m.username, m.status]),
      expected: [
        ['ada', 'offline'],
        ['bea', 'online'],
      ],
    });
  });

  test('a card shows each person’s Daisy ladder rating and record', async () => {
    const state = (actorId: string) => ({
      actorId,
      ladder: 'freestyle' as const,
      division: 'youth' as const,
      rating: 1600.4,
      deviation: 40,
      volatility: 0.06,
      lastRatedAt: '2026-11-01T00:00:00.000Z',
    });
    const list = await read({
      cards: async () => ({
        ratings: [state(ada)],
        records: [
          {
            actorId: ada,
            status: 'completed',
            outcome: { kind: 'winner' as const, side: 'affirmative' },
            seat: { kind: 'side' as const, side: 'affirmative', slot: 0 },
            rounds: 3,
          },
          {
            actorId: ada,
            status: 'completed',
            outcome: { kind: 'winner' as const, side: 'negative' },
            seat: { kind: 'side' as const, side: 'affirmative', slot: 0 },
            rounds: 1,
          },
        ],
      }),
    });
    assert({
      given:
        'Ada rated on Youth – Freestyle with a record, and Bea on Open not yet rated',
      should:
        'show one rating per ladder, Ada’s on Youth with her division and record, and Bea’s unrated on her own division',
      actual: list.people.map((m) => ({
        ratings: m.ratings.map((r) => [
          `${r.ladder.division}:${r.ladder.style}`,
          r.rating,
        ]),
        division: m.division,
        record: [m.wins, m.losses],
      })),
      expected: [
        {
          ratings: [
            ['open:freestyle', null],
            ['youth:freestyle', 1600],
          ],
          division: 'youth',
          record: [3, 1],
        },
        {
          ratings: [
            ['open:freestyle', null],
            ['youth:freestyle', null],
          ],
          division: 'open',
          record: [0, 0],
        },
      ],
    });
  });

  test('a judge’s blinded debater shows no rating', async () => {
    const list = await read({
      blinded: async () => [ada],
      cards: async () => ({
        ratings: [
          {
            actorId: ada,
            ladder: 'freestyle',
            division: 'open',
            rating: 1500,
            deviation: 40,
            volatility: 0.06,
            lastRatedAt: null,
          },
        ],
        records: [],
      }),
    });
    assert({
      given: 'a viewer judging Ada with no ballot yet',
      should: 'hide the rating from them and say so, keeping only her ladder',
      actual: [list.people[0]?.ratings[0], list.people[0]?.division],
      expected: [
        {
          ladder: { style: 'freestyle', division: 'open' },
          rating: null,
          provisional: false,
          hidden: true,
        },
        // Her ladder comes from her age record, which no blinding touches.
        'youth',
      ],
    });
  });

  test('a full page names where the next one starts', async () => {
    const rows = Array.from({ length: PEOPLE_PAGE + 1 }, (_, index) =>
      row(`${String(index).padStart(2, '0')}${'d'.repeat(22)}`, `m${index}`),
    );
    const list = await read({
      activity: async (ids) =>
        new Map(ids.map((id) => [id, 'active' as const])),
      page: async () => ({
        rows,
        counts: { everyone: rows.length, friends: 0, online: rows.length },
        self: { chosen: 'online', placement: null },
      }),
    });
    const last = rows[PEOPLE_PAGE - 1]!;
    assert({
      given: 'one row more than a page',
      should: 'answer a page and a cursor at its last row',
      actual: [list.people.length, decodePeopleListCursor(list.nextCursor!)],
      expected: [
        PEOPLE_PAGE,
        {
          friend: false,
          online: true,
          username: last.username,
          actorId: last.actorId,
        },
      ],
    });
  });

  test('the budget is spent before anything is read', async () => {
    const seen: string[] = [];
    await read({
      limit: async () => {
        seen.push('limit');
      },
      onlineActorIds: async () => {
        seen.push('scan');
        return [];
      },
    });
    assert({
      given: 'a read',
      should: 'spend its budget first',
      actual: seen,
      expected: ['limit', 'scan'],
    });
  });
});

describe('list cursors', () => {
  test('round trip, and refuse anything tampered', async () => {
    const cursor = {
      friend: true,
      online: false,
      username: 'ada',
      actorId: ada,
    };
    assert({
      given: 'an encoded position',
      should: 'decode to itself',
      actual: decodePeopleListCursor(encodePeopleListCursor(cursor)),
      expected: cursor,
    });
    await assertRejects({
      given: 'a cursor that is not one of ours',
      should: 'refuse rather than probe',
      code: 'VALIDATION',
      actual: async () =>
        decodePeopleListCursor(Buffer.from('[1,2,3]').toString('base64url')),
    });
  });
});
