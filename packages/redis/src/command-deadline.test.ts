import { virtualClock } from '@daisy/clock/testing';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { RedisCommandTimedOut, withCommandDeadline } from './command-deadline';
import type { RedisTransport } from './transport';

setupRitewayBun();

/** A connection that answers `get` with its name, or never once `stalled`. */
const fakeConnection = (name: string, stalled: () => boolean) => {
  let closed = false;
  const answer = <T>(value: T) =>
    stalled() ? new Promise<T>(() => {}) : Promise.resolve(value);
  const transport: RedisTransport = {
    connect: () => answer(undefined),
    ping: (() => answer('PONG')) as RedisTransport['ping'],
    send: () => answer(name),
    get: () => answer(name),
    del: () => answer(1),
    getdel: () => answer(name),
    close: () => {
      closed = true;
    },
  };
  return { transport, closed: () => closed };
};

const outcome = async (work: Promise<unknown>) => {
  try {
    return { answered: await work };
  } catch (error) {
    return { refused: error instanceof RedisCommandTimedOut };
  }
};

describe('withCommandDeadline', () => {
  test('a command Redis answers in time', async () => {
    const waits = virtualClock();
    const transport = withCommandDeadline({
      dial: () => fakeConnection('first', () => false).transport,
      waits,
      deadlineMs: 1_000,
    });

    assert({
      given: 'a Redis that answers',
      should: 'return its answer and leave no wait behind',
      actual: [await transport.get('key'), waits.sleepers()],
      expected: ['first', 0],
    });
  });

  test('a stalled Redis (LAUNCH-8.8a)', async () => {
    const waits = virtualClock();
    let stalled = true;
    const dialed: ReturnType<typeof fakeConnection>[] = [];
    const transport = withCommandDeadline({
      dial: () => {
        const connection = fakeConnection(`dial-${dialed.length + 1}`, () =>
          dialed.length === 1 ? stalled : false,
        );
        dialed.push(connection);
        return connection.transport;
      },
      waits,
      deadlineMs: 1_000,
    });
    const pending = outcome(transport.get('key'));
    await waits.advance(999);
    const early = await Promise.race([pending, Promise.resolve('waiting')]);
    await waits.advance(1);
    const refused = await pending;
    stalled = false;

    assert({
      given: 'a connected Redis that never answers',
      should: 'refuse the command at its deadline, not before',
      actual: [early, refused],
      expected: ['waiting', { refused: true }],
    });
    assert({
      given: 'a command past its deadline',
      should:
        'abandon its connection and answer the next command on a fresh one',
      actual: [dialed[0]!.closed(), await transport.get('key')],
      expected: [true, 'dial-2'],
    });
  });

  test('an injected client', async () => {
    const waits = virtualClock();
    const only = fakeConnection('injected', () => true);
    const transport = withCommandDeadline({
      dial: () => only.transport,
      waits,
      deadlineMs: 1_000,
    });
    const pending = outcome(transport.send('PING', []));
    await waits.advance(1_000);

    assert({
      given: 'a dial that returns the one client it was given',
      should: 'refuse at the deadline and keep that client open',
      actual: [await pending, only.closed()],
      expected: [{ refused: true }, false],
    });
  });
});

test('a transport method that throws at once', async () => {
  const waits = virtualClock();
  const only = fakeConnection('throws', () => false);
  let dials = 0;
  const transport = withCommandDeadline({
    dial: () => {
      dials += 1;
      return {
        ...only.transport,
        get: () => {
          throw new Error('Invalid key');
        },
      };
    },
    waits,
    deadlineMs: 1_000,
  });
  const refused = await transport.get('key').then(
    () => 'answered',
    (error: Error) => error.message,
  );
  await waits.advance(1_000);
  assert({
    given: 'a method that throws synchronously',
    should:
      'reject with its own error, clear the deadline and keep the connection',
    actual: [refused, waits.sleepers(), dials, only.closed()],
    expected: ['Invalid key', 0, 1, false],
  });
});

test('a busy connection still answering (AUTH-3.10)', async () => {
  const waits = virtualClock();
  let dials = 0;
  let closed = false;
  let answerSecond = (_: string) => {};
  const busy = fakeConnection('busy', () => false);
  const transport = withCommandDeadline({
    dial: () => {
      dials += 1;
      return {
        ...busy.transport,
        // The first command waits behind a queue; the second is answered meanwhile.
        get: (key) =>
          key === 'first'
            ? new Promise<string | null>(() => {})
            : new Promise<string | null>((resolve) => {
                answerSecond = resolve;
              }),
        close: () => {
          closed = true;
        },
      };
    },
    waits,
    deadlineMs: 1_000,
  });
  const first = outcome(transport.get('first'));
  const second = transport.get('second');
  await waits.advance(500);
  answerSecond('answered');
  await waits.advance(500);
  assert({
    given:
      'a command past its deadline on a connection that answered another since',
    should: 'refuse that command only, and keep the busy connection',
    actual: [await first, await second, dials, closed],
    expected: [{ refused: true }, 'answered', 1, false],
  });
});
