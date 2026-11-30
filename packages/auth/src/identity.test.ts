import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import type { BetaAccessState } from '@daisy/protocol/beta-access';
import {
  awaitsApproval,
  claimedUsername,
  resolveIdentity,
  type VerifiedSession,
} from './identity';

setupRitewayBun();

const now = () => '2026-01-01T12:00:00.000Z';
const session = (
  overrides: Partial<VerifiedSession> = {},
): VerifiedSession => ({
  userId: 'user1',
  emailVerified: true,
  username: 'ada',
  expiresAt: '2026-01-02T00:00:00.000Z',
  ...overrides,
});
const resolveWith = (
  found: VerifiedSession | null,
  cookie = 'c=1',
  beta: BetaAccessState | null = 'approved',
  ageBand: 'adult' | '16-17' | null = 'adult',
) =>
  resolveIdentity({
    cookie,
    readSession: async () => found,
    readActor: async (userId) => ({ id: 'actor1', userId }),
    readParticipation: async () => ({
      betaState: beta,
      ageBand,
      restricted: false,
    }),
    now,
  });

describe('resolveIdentity', () => {
  test('a verified, unexpired session with a username is a member', async () => {
    assert({
      given: 'a live session whose user completed onboarding',
      should: 'grant debate:create only',
      actual: await resolveWith(session()),
      expected: {
        state: 'member',
        username: 'ada',
        principal: {
          kind: 'user',
          userId: 'user1',
          actorId: 'actor1',
        },
      },
    });
  });

  test('a claimed account without approved beta access is waitlisted (ADR 0075)', async () => {
    const waitlisted = (reason: string) => ({
      state: 'waitlisted',
      username: 'ada',
      reason,
      principal: { kind: 'user', userId: 'user1', actorId: 'actor1' },
    });
    assert({
      given:
        'pending, revoked and missing beta access, approval or pending without an age record, and an approved 16-17 account',
      should:
        'wait with its reason until it is approved with an age record at the 13+ floor',
      actual: [
        await resolveWith(session(), 'c=1', 'pending'),
        await resolveWith(session(), 'c=1', 'revoked'),
        await resolveWith(session(), 'c=1', null),
        await resolveWith(session(), 'c=1', 'approved', null),
        await resolveWith(session(), 'c=1', 'pending', null),
        await resolveWith(session(), 'c=1', 'approved', '16-17'),
      ],
      expected: [
        waitlisted('pending'),
        waitlisted('revoked'),
        waitlisted('pending'),
        waitlisted('age-required'),
        waitlisted('age-required'),
        {
          state: 'member',
          username: 'ada',
          principal: { kind: 'user', userId: 'user1', actorId: 'actor1' },
        },
      ],
    });
  });

  test('a sanction in force outranks every other participation fact (ADR 0103)', async () => {
    const restrictedWith = (betaState: BetaAccessState | null) =>
      resolveIdentity({
        cookie: 'c=1',
        readSession: async () => session(),
        readActor: async (userId) => ({ id: 'actor1', userId }),
        readParticipation: async () => ({
          betaState,
          ageBand: 'adult',
          restricted: true,
        }),
        now,
      });
    const username = session().username;
    const expected = {
      state: 'restricted',
      username,
      principal: { kind: 'user', userId: session().userId, actorId: 'actor1' },
    };
    assert({
      given: 'a suspended or banned account, approved, revoked or never listed',
      should: 'be restricted with its actor, never waitlisted',
      actual: [
        await restrictedWith('approved'),
        await restrictedWith('revoked'),
        await restrictedWith(null),
      ],
      expected: [expected, expected, expected],
    });
  });

  test('an unreadable beta access state fails closed', async () => {
    assert({
      given: 'a beta access store that throws',
      should: 'resolve unavailable, never a member',
      actual: await resolveIdentity({
        cookie: 'c=1',
        readSession: async () => session(),
        readActor: async (userId) => ({ id: 'actor1', userId }),
        readParticipation: async () => {
          throw new Error('database down');
        },
        now,
      }),
      expected: { state: 'unavailable', principal: { kind: 'anonymous' } },
    });
  });

  test('a session without a username is provisional and holds no permission', async () => {
    assert({
      given: 'a verified user who has not claimed a username',
      should: 'resolve to a user principal with no permissions',
      actual: await resolveWith(session({ username: null })),
      expected: {
        state: 'provisional',
        principal: { kind: 'user', userId: 'user1', actorId: null },
      },
    });
  });

  test('member identity is the durable actor mapping', async () => {
    assert({
      given: 'a verified username with a missing or foreign actor row',
      should: 'resolve unavailable instead of inventing an actor',
      actual: await resolveIdentity({
        cookie: 'c=1',
        readSession: async () => session(),
        readActor: async () => ({ id: 'actor1', userId: 'foreign' }),
        readParticipation: async () => ({
          betaState: 'approved',
          ageBand: 'adult',
          restricted: false,
        }),
        now,
      }),
      expected: { state: 'unavailable', principal: { kind: 'anonymous' } },
    });
  });
  test('absent, unverified and expired sessions are anonymous', async () => {
    const anonymous = { state: 'anonymous', principal: { kind: 'anonymous' } };
    assert({
      given: 'no session, an unverified email and an expired session',
      should: 'all resolve anonymous',
      actual: [
        await resolveWith(null),
        await resolveWith(session({ emailVerified: false })),
        await resolveWith(session({ expiresAt: '2026-01-01T12:00:00.000Z' })),
        await resolveWith(session({ expiresAt: 'not a date' })),
      ],
      expected: [anonymous, anonymous, anonymous, anonymous],
    });
  });

  test('a missing cookie skips the lookup', async () => {
    let looked = false;
    const result = await resolveIdentity({
      readActor: async (userId) => ({ id: 'actor1', userId }),
      readParticipation: async () => ({
        betaState: 'approved',
        ageBand: 'adult',
        restricted: false,
      }),
      cookie: null,
      readSession: async () => {
        looked = true;
        return session();
      },
      now,
    });
    assert({
      given: 'a request with no cookie header',
      should: 'resolve anonymous without reading a session',
      actual: [result.state, looked],
      expected: ['anonymous', false],
    });
  });

  test('a failing lookup resolves unavailable with no permissions, never a guess', async () => {
    const result = await resolveIdentity({
      readActor: async (userId) => ({ id: 'actor1', userId }),
      readParticipation: async () => ({
        betaState: 'approved',
        ageBand: 'adult',
        restricted: false,
      }),
      cookie: 'c=1',
      readSession: async () => {
        throw new Error('database down');
      },
      now,
    });
    assert({
      given: 'a session store that throws',
      should: 'fail closed as unavailable, holding no principal permissions',
      actual: result,
      expected: { state: 'unavailable', principal: { kind: 'anonymous' } },
    });
  });

  test('request-supplied roles and identity fields are ignored', async () => {
    const forged = {
      ...session({ username: null }),
      permissions: ['debate:manage'],
      role: 'admin',
      kind: 'service',
    } as VerifiedSession;
    assert({
      given: 'a lookup result carrying extra role and permission fields',
      should: 'derive the principal only from the verified facts',
      actual: (await resolveWith(forged)).principal,
      expected: { kind: 'user', userId: 'user1', actorId: null },
    });
  });
  test('an actor-store outage cannot establish a member identity', async () => {
    assert({
      given: 'a valid session followed by an unavailable durable actor mapping',
      should:
        'fail closed without exposing the store exception or guessing identity',
      actual: await resolveIdentity({
        cookie: 'c=1',
        readSession: async () => session(),
        readActor: async () => {
          throw new Error('private store failure');
        },
        readParticipation: async () => ({
          betaState: 'approved',
          ageBand: 'adult',
          restricted: false,
        }),
        now,
      }),
      expected: { state: 'unavailable', principal: { kind: 'anonymous' } },
    });
  });
});

test('the claimed username, approved or waiting (ISSUE-690)', () => {
  const user = { kind: 'user', userId: 'user1', actorId: 'actor1' } as const;
  assert({
    given:
      'a member, a pending, revoked and age-required account, a provisional account and a visitor',
    should:
      'give the username to every account that claimed one, and null to the rest',
    actual: [
      claimedUsername({ state: 'member', username: 'ada', principal: user }),
      ...(['pending', 'revoked', 'age-required'] as const).map((reason) =>
        claimedUsername({
          state: 'waitlisted',
          username: 'ada',
          reason,
          principal: user,
        }),
      ),
      claimedUsername({
        state: 'provisional',
        principal: { ...user, actorId: null },
      }),
      claimedUsername({ state: 'anonymous', principal: { kind: 'anonymous' } }),
    ],
    expected: ['ada', 'ada', 'ada', 'ada', null, null],
  });
});

describe('resolveIdentity temporary failures', () => {
  test('only a failure the adapter calls temporary is marked', async () => {
    const refusal = new Error('refused');
    const fail = (error: Error) => async () => {
      throw error;
    };
    const resolve = (over: object) =>
      resolveIdentity({
        cookie: 'c',
        now,
        readSession: async () => session(),
        readActor: async (userId) => ({ id: 'actor1', userId }),
        readParticipation: async () => ({
          betaState: 'approved',
          ageBand: 'adult',
          restricted: false,
        }),
        isTemporary: (error) => error === refusal,
        ...over,
      });
    const unavailable = {
      state: 'unavailable',
      principal: { kind: 'anonymous' },
    };
    assert({
      given:
        'a refused session read, a refused actor read, a failed read and no actor row',
      should: 'mark only the two refusals temporary, holding no exception',
      actual: [
        await resolve({ readSession: fail(refusal) }),
        await resolve({ readActor: fail(refusal) }),
        await resolve({ readActor: fail(new Error('bug')) }),
        await resolve({ readActor: async () => null }),
      ],
      expected: [
        { ...unavailable, temporary: true },
        { ...unavailable, temporary: true },
        unavailable,
        unavailable,
      ],
    });
  });
});

test('awaitsApproval (ADR 0974)', () => {
  const principal = { kind: 'user' as const, userId: 'u', actorId: 'a' };
  const waiting = (reason: 'pending' | 'revoked' | 'age-required') =>
    awaitsApproval({ state: 'waitlisted', username: 'ada', reason, principal });
  assert({
    given: 'a waiting account pending, paused or missing its age, and a member',
    should: 'be true only for one pending approval',
    actual: [
      waiting('pending'),
      waiting('revoked'),
      waiting('age-required'),
      awaitsApproval({ state: 'member', username: 'ada', principal }),
    ],
    expected: [true, false, false, false],
  });
});
