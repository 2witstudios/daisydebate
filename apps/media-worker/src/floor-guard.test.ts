import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  FLOOR_GOVERNANCE_LAPSE_MS,
  FLOOR_GUARD_CREDENTIAL_MARGIN_MS,
  FLOOR_GUARD_CREDENTIAL_MS,
  FLOOR_GUARD_CREDENTIAL_RENEW_MS,
  FLOOR_OUTAGE_BOUND_MS,
} from '@daisy/protocol/floor-guard';
import {
  FLOOR_GUARD_ASKS_PER_PASS,
  credentialIssued,
  credentialRefused,
  floorGuardStep,
  initialFloorGuard,
  publishingClosed,
  type FloorGuardState,
  type GovernanceRead,
} from './floor-guard';
setupRitewayBun();

const session = {
  roundId: 'r'.repeat(24),
  sessionId: 's'.repeat(24),
  room: 'a'.repeat(24),
};
const credential = {
  sessionId: session.sessionId,
  room: session.room,
  urls: ['http://127.0.0.1:7880'],
  token: 'token',
  governedForMs: 0,
};
/** A read sent at `sentAtMs`, with the database `governedForMs` short of the lapse. */
const read = (
  sentAtMs: number,
  governedForMs: number | null,
  sessions = [session],
): GovernanceRead => ({
  sentAtMs,
  dbNowMs: 1_000_000,
  governedUntilMs: governedForMs === null ? null : 1_000_000 + governedForMs,
  sessions,
});
/** A guard holding a fresh credential for `session`, governed until `lapsesAtMs`. */
const guarded = (lapsesAtMs: number): FloorGuardState =>
  credentialIssued(
    floorGuardStep(initialFloorGuard, read(0, lapsesAtMs), 0).state,
    { askedAtMs: 0, reportedCloses: 0, credential },
  );
const kinds = (effects: readonly { kind: string }[]) =>
  effects.map((effect) => effect.kind);

describe('the stated bound', () => {
  test('it is the lapse, one guard pass, one read and two vendor calls', () => {
    assert({
      given: 'DEC-534',
      should: 'close every microphone within 11 s of web’s last renewal',
      actual: [FLOOR_GOVERNANCE_LAPSE_MS, FLOOR_OUTAGE_BOUND_MS],
      expected: [5_000, 11_000],
    });
  });
});

describe('floorGuardStep', () => {
  test('a governed floor asks for credentials and closes nothing', () => {
    const first = floorGuardStep(initialFloorGuard, read(0, 5_000), 0);
    assert({
      given: 'a first read while web governs, with one live session',
      should: 'ask web for that room’s credential, reporting no close',
      actual: first.effects,
      expected: [
        {
          kind: 'credential',
          roundId: session.roundId,
          sessionId: session.sessionId,
          closes: 0,
        },
      ],
    });
    assert({
      given: 'a fresh credential and governance renewed',
      should: 'do nothing',
      actual: floorGuardStep(guarded(5_000), read(1_000, 5_000), 1_000).effects,
      expected: [],
    });
  });

  test('a lapse by the database clock closes every room it holds a credential for', () => {
    const lapsed = floorGuardStep(guarded(5_000), read(6_000, -1_000), 6_000);
    assert({
      given: 'governance a second past its instant by the database clock',
      should: 'report the lapse once, then close the room',
      actual: kinds(lapsed.effects),
      expected: ['lapsed', 'close'],
    });
    assert({
      given: 'the next pass while the lapse lasts',
      should:
        'close again, so a rejoin on a token refreshed before the close is caught',
      actual: kinds(
        floorGuardStep(lapsed.state, read(7_000, -2_000), 7_000).effects,
      ),
      expected: ['close'],
    });
  });

  test('an unreadable database counts the last estimate down, and asks web', () => {
    const state = guarded(5_000);
    assert({
      given: 'no read before the estimated lapse',
      should: 'close nothing, and ask web through one room whether it governs',
      actual: floorGuardStep(state, null, 4_999).effects,
      expected: [
        {
          kind: 'credential',
          roundId: session.roundId,
          sessionId: session.sessionId,
          closes: 0,
        },
      ],
    });
    assert({
      given: 'no read once the estimate has passed',
      should: 'close every room from what it last read, and still ask web',
      actual: kinds(floorGuardStep(state, null, 5_000).effects),
      expected: ['lapsed', 'close', 'credential'],
    });
  });

  test('web’s own word that it governs keeps a worker-only fault from closing anything', () => {
    const lapsed = floorGuardStep(guarded(5_000), null, 5_000);
    const vouched = credentialIssued(lapsed.state, {
      askedAtMs: 5_000,
      reportedCloses: 0,
      credential: { ...credential, governedForMs: 4_000 },
    });
    assert({
      given:
        'the database unreadable but web answering that it governs 4 s more',
      should: 'read web as governing again, and close nothing',
      actual: kinds(floorGuardStep(vouched, null, 6_000).effects),
      expected: ['restored', 'credential'],
    });
    assert({
      given: 'web answering that it no longer governs',
      should: 'leave the lapse as it was',
      actual: credentialIssued(lapsed.state, {
        askedAtMs: 5_000,
        reportedCloses: 0,
        credential,
      }).governance,
      expected: lapsed.state.governance,
    });
    assert({
      given: 'web vouching for less than the database already showed',
      should: 'never shorten the estimate',
      actual: credentialIssued(guarded(9_000), {
        askedAtMs: 1_000,
        reportedCloses: 0,
        credential: { ...credential, governedForMs: 1_000 },
      }).governance,
      expected: { kind: 'governed', lapsesAtMs: 9_000 },
    });
  });

  test('the estimate is never later than the database’s', () => {
    assert({
      given: 'a read sent at 10 s that saw 5 s of governance left',
      should: 'lapse at 15 s on this clock, however long the read took',
      actual: floorGuardStep(initialFloorGuard, read(10_000, 5_000), 12_000)
        .state.governance,
      expected: { kind: 'governed', lapsesAtMs: 15_000 },
    });
    assert({
      given: 'no web process ever having renewed governance',
      should: 'count as lapsed from the read',
      actual: floorGuardStep(initialFloorGuard, read(10_000, null), 10_000)
        .state.governance,
      expected: { kind: 'lapsed', lapsesAtMs: 10_000, sinceMs: 10_000 },
    });
  });

  test('a room it holds no usable credential for is named, not silently skipped', () => {
    const expired = floorGuardStep(
      guarded(5_000),
      null,
      FLOOR_GUARD_CREDENTIAL_MS,
    );
    assert({
      given: 'a lapse after the credential stopped being usable',
      should: 'report the room as uncovered and send no close',
      actual: expired.effects.filter((effect) => effect.kind !== 'credential'),
      expected: [
        {
          kind: 'lapsed',
          lateMs: FLOOR_GUARD_CREDENTIAL_MS - 5_000,
          rooms: 1,
          uncovered: [session.sessionId],
        },
      ],
    });
  });

  test('when web governs again it is told of the close, and only then', () => {
    const lapsed = floorGuardStep(guarded(5_000), read(6_000, -1_000), 6_000);
    const closed = publishingClosed(lapsed.state, session.sessionId);
    assert({
      given: 'a closed room while the lapse lasts',
      should: 'not tell web, which could not reopen it yet',
      actual: floorGuardStep(closed, null, 7_000).effects.map((effect) =>
        effect.kind === 'credential'
          ? ['credential', effect.closes]
          : [effect.kind],
      ),
      expected: [['close'], ['credential', 0]],
    });
    const back = floorGuardStep(closed, read(8_000, 5_000), 8_000);
    assert({
      given: 'governance renewed after the close',
      should: 'report the restore and tell web the room was closed',
      actual: back.effects,
      expected: [
        { kind: 'restored', durationMs: 2_000 },
        {
          kind: 'credential',
          roundId: session.roundId,
          sessionId: session.sessionId,
          closes: 1,
        },
      ],
    });
    const told = credentialIssued(back.state, {
      askedAtMs: 8_000,
      reportedCloses: 1,
      credential,
    });
    assert({
      given: 'web answered the report',
      should: 'ask nothing more',
      actual: floorGuardStep(told, read(9_000, 5_000), 9_000).effects,
      expected: [],
    });
  });

  test('a credential is renewed before it runs out, and dropped when its room moves', () => {
    const usableUntil =
      FLOOR_GUARD_CREDENTIAL_MS - FLOOR_GUARD_CREDENTIAL_MARGIN_MS;
    const at = usableUntil - FLOOR_GUARD_CREDENTIAL_RENEW_MS + 1;
    assert({
      given: 'a credential within its renewal window, web governing',
      should: 'ask for a fresh one',
      actual: kinds(
        floorGuardStep(guarded(at + 5_000), read(at, 5_000), at).effects,
      ),
      expected: ['credential'],
    });
    const moved = floorGuardStep(
      guarded(5_000),
      read(1_000, 5_000, [{ ...session, room: 'b'.repeat(24) }]),
      1_000,
    );
    assert({
      given: 'a session moved to a fresh vendor room',
      should: 'forget the old room’s credential and ask for the new one',
      actual: [moved.state.rooms[0]?.credential, kinds(moved.effects)],
      expected: [null, ['credential']],
    });
    assert({
      given: 'a credential answered for a room the session has left',
      should: 'not be kept',
      actual: credentialIssued(moved.state, {
        askedAtMs: 1_000,
        reportedCloses: 0,
        credential,
      }).rooms[0]?.credential,
      expected: null,
    });
  });

  test('a pass asks web for a few credentials, reports of a close first', () => {
    const many = Array.from(
      { length: FLOOR_GUARD_ASKS_PER_PASS + 4 },
      (_, i) => ({
        ...session,
        sessionId: `${'s'.repeat(20)}${String(i).padStart(4, '0')}`,
      }),
    );
    const first = floorGuardStep(initialFloorGuard, read(0, 5_000, many), 0);
    const closedLast = publishingClosed(
      first.state,
      many[many.length - 1]!.sessionId,
    );
    const asks = floorGuardStep(
      closedLast,
      read(1_000, 5_000, many),
      1_000,
    ).effects;
    assert({
      given: 'more live sessions than one pass asks for, the last one closed',
      should: 'ask for at most the cap, the closed one first',
      actual: [
        first.effects.length,
        asks.length,
        asks[0]?.kind === 'credential' && asks[0].closes > 0,
      ],
      expected: [FLOOR_GUARD_ASKS_PER_PASS, FLOOR_GUARD_ASKS_PER_PASS, true],
    });
  });

  test('without a read it asks web through each room in turn, and drops one web refuses', () => {
    const other = {
      ...session,
      sessionId: 'o'.repeat(24),
      room: 'b'.repeat(24),
    };
    const both = floorGuardStep(
      initialFloorGuard,
      read(0, 5_000, [session, other]),
      0,
    ).state;
    const first = floorGuardStep(both, null, 1_000);
    const second = floorGuardStep(first.state, null, 2_000);
    const asked = (effects: typeof first.effects) =>
      effects.flatMap((effect) =>
        effect.kind === 'credential' ? [effect.sessionId] : [],
      );
    assert({
      given: 'two rooms and two passes without a database read',
      should: 'ask web through a different room each pass',
      actual: [
        asked(first.effects).filter((id) => id === session.sessionId).length +
          asked(second.effects).filter((id) => id === other.sessionId).length,
      ],
      expected: [2],
    });
    assert({
      given: 'web refusing one room (its session ended)',
      should: 'stop guarding it and keep the other',
      actual: credentialRefused(second.state, session.sessionId).rooms.map(
        (room) => room.sessionId,
      ),
      expected: [other.sessionId],
    });
  });

  test('an ended session leaves the guard', () => {
    assert({
      given: 'a read that no longer lists the session',
      should: 'guard nothing',
      actual: floorGuardStep(guarded(5_000), read(1_000, 5_000, []), 1_000)
        .state.rooms,
      expected: [],
    });
  });
});
