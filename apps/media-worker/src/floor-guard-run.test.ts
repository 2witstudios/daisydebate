import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { virtualClock } from '@daisy/clock/testing';
import { createAppError } from '@daisy/errors';
import {
  FLOOR_GOVERNANCE_LAPSE_MS,
  FLOOR_OUTAGE_BOUND_MS,
} from '@daisy/protocol/floor-guard';
import { createFloorGuard } from './floor-guard-run';
setupRitewayBun();

const session = {
  roundId: 'r'.repeat(24),
  sessionId: 's'.repeat(24),
  room: 'a'.repeat(24),
};

/**
 * A worker's guard against a fake web and LiveKit. `web.up` says whether web
 * renews governance and answers; the database answers unless `db.up` is false.
 */
const stalled = {
  roundId: 'q'.repeat(24),
  sessionId: 't'.repeat(24),
  room: 'b'.repeat(24),
};

const world = (sessions = [session]) => {
  const waits = virtualClock(0);
  const web = {
    up: true,
    governedUntilMs: 5_000,
    reported: [] as boolean[],
  };
  const db = { up: true, readsWhileDown: 0 };
  const room = { open: true, closes: 0 };
  const logs: string[] = [];
  const guard = createFloorGuard({
    read: async () => {
      if (!db.up) {
        db.readsWhileDown++;
        return new Promise<never>(() => {});
      }
      if (web.up) web.governedUntilMs = waits.nowMs() + 5_000;
      return {
        nowMs: waits.nowMs(),
        governedUntilMs: web.governedUntilMs,
        sessions,
      };
    },
    credential: async (request, signal) => {
      // A request web never answers, until its own deadline.
      if (request.sessionId === stalled.sessionId)
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () =>
            reject(createAppError('INFRASTRUCTURE')),
          ),
        );
      if (!web.up) throw createAppError('INFRASTRUCTURE');
      web.reported.push(request.closed);
      // The engine reopens what it grants once told of the close.
      if (request.closed) room.open = true;
      return {
        sessionId: request.sessionId,
        room: session.room,
        urls: ['http://127.0.0.1:7880'],
        token: 'token',
        governedForMs: web.up ? 5_000 : 0,
      };
    },
    roomGuard: () => ({
      closePublishing: async () => {
        const wasOpen = room.open;
        room.open = false;
        room.closes++;
        return wasOpen ? 1 : 0;
      },
    }),
    waits,
    logger: { log: (event) => void logs.push(event) },
  });
  /** One guard pass a second, as the worker runs it, for `seconds`. */
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      const pass = guard.tick();
      await waits.advance(1_000);
      await pass;
    }
  };
  return { waits, web, db, room, logs, run, guard };
};

describe('createFloorGuard', () => {
  test('a web outage closes the open microphone within the bound', async () => {
    const w = world();
    await w.run(3);
    // The bound runs from web's last renewal, not from when it was noticed.
    const lastRenewalMs = w.web.governedUntilMs - FLOOR_GOVERNANCE_LAPSE_MS;
    w.web.up = false;
    let closedAtMs: number | null = null;
    for (let i = 0; i < 15 && closedAtMs === null; i++) {
      await w.run(1);
      if (!w.room.open) closedAtMs = w.waits.nowMs();
    }
    assert({
      given: 'web stopping mid-speech with the speaker’s microphone open',
      should: 'close it no later than 11 s after web’s last renewal',
      actual:
        closedAtMs !== null &&
        closedAtMs - lastRenewalMs <= FLOOR_OUTAGE_BOUND_MS,
      expected: true,
    });
    assert({
      given: 'the lapse',
      should: 'log the lapse and the close, and tell web nothing yet',
      actual: [w.logs.slice(0, 2), w.web.reported.includes(true)],
      expected: [['media.floor.lapsed', 'media.floor.closed'], false],
    });
  });

  test('a database outage closes it too, and web’s return reopens only through the engine', async () => {
    const w = world();
    await w.run(2);
    w.db.up = false;
    w.web.up = false;
    await w.run(10);
    assert({
      given: 'the database unreachable as well as web',
      should: 'close the microphone on the last estimate',
      actual: w.room.open,
      expected: false,
    });
    w.db.up = true;
    w.web.up = true;
    await w.run(2);
    assert({
      given: 'web and the database back',
      should:
        'tell web of the close once, so its pass reopens the floor, and close no more',
      actual: [
        w.web.reported.filter(Boolean).length,
        w.room.open,
        w.logs.includes('media.floor.restored'),
      ],
      expected: [1, true, true],
    });
  });

  test('a credential request web never answers does not hold back the lapse', async () => {
    const w = world([session, stalled]);
    await w.run(3);
    // The bound runs from web's last renewal, not from when it was noticed.
    const lastRenewalMs = w.web.governedUntilMs - FLOOR_GOVERNANCE_LAPSE_MS;
    w.web.up = false;
    let closedAtMs: number | null = null;
    for (let i = 0; i < 15 && closedAtMs === null; i++) {
      await w.run(1);
      if (!w.room.open) closedAtMs = w.waits.nowMs();
    }
    assert({
      given:
        'another room’s credential request in flight on every pass as governance lapses',
      should: 'still close the open microphone inside the bound',
      actual:
        closedAtMs !== null &&
        closedAtMs - lastRenewalMs <= FLOOR_OUTAGE_BOUND_MS,
      expected: true,
    });
    await w.waits.advance(5_000);
    await w.guard.settled();
  });

  test('a database the worker alone cannot read closes nothing while web vouches', async () => {
    const w = world();
    await w.run(3);
    w.db.up = false;
    await w.run(15);
    assert({
      given: 'the worker losing the database while web still governs',
      should:
        'take web’s word, never close the microphone, and keep one hung read at most',
      actual: [w.room.closes, w.room.open, w.db.readsWhileDown],
      expected: [0, true, 1],
    });
  });

  test('a governed floor is left alone', async () => {
    const w = world();
    await w.run(30);
    assert({
      given: 'web renewing governance throughout',
      should: 'never close a microphone',
      actual: [w.room.closes, w.room.open],
      expected: [0, true],
    });
  });
});
