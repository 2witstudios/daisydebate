import { afterMs, type Waits } from '@daisy/clock';
import type { RedisTransport } from './transport';

/**
 * How long one step of a Redis command (its connect, then the command) may
 * take (LAUNCH-8.8a). A Redis that is connected but answers nothing is then
 * refused like one that is gone, so no request waits on expendable state
 * longer than this. Well above a loaded Redis's queue: a flood of thousands of
 * requests a second must still be answered, not refused (AUTH-3.10).
 */
export const REDIS_COMMAND_DEADLINE_MS = 3_000;

/** A Redis command that did not answer within its deadline. */
export class RedisCommandTimedOut extends Error {
  constructor() {
    super('Redis command timed out');
    this.name = 'RedisCommandTimedOut';
  }
}

/**
 * Every command on `dial`'s connection, bounded by `deadlineMs` on injected
 * time. A command past its deadline is refused. If its connection has answered
 * nothing since that command was sent, the connection is silent, not merely
 * busy, and is abandoned: it may yet answer the command it lost, and that
 * answer must never reach a later command. The next command dials afresh. A
 * busy connection still answering keeps its other commands. A dial that
 * returns the same client (an injected one) keeps it.
 */
export function withCommandDeadline(input: {
  readonly dial: () => RedisTransport;
  readonly waits: Waits;
  readonly deadlineMs: number;
}): RedisTransport {
  const connect = () => ({
    client: input.dial(),
    answeredAtMs: Number.NEGATIVE_INFINITY,
  });
  let current = connect();
  const bounded =
    <A extends unknown[], T>(
      call: (client: RedisTransport, ...args: A) => Promise<T>,
    ) =>
    (...args: A): Promise<T> => {
      const connection = current;
      const sentAtMs = input.waits.nowMs();
      let cancel = () => {};
      const expired = new Promise<never>((_, reject) => {
        cancel = afterMs(input.waits, input.deadlineMs, () => {
          if (current === connection && connection.answeredAtMs < sentAtMs) {
            current = connect();
            if (current.client !== connection.client) connection.client.close();
          }
          reject(new RedisCommandTimedOut());
        });
      });
      // Called inside the chain: a method that throws at once rejects here and
      // clears the deadline, never leaving it to abandon a healthy connection.
      return Promise.race([
        Promise.resolve()
          .then(() => call(connection.client, ...args))
          .then((answer) => {
            connection.answeredAtMs = input.waits.nowMs();
            return answer;
          }),
        expired,
      ]).finally(() => cancel());
    };
  type Key = Parameters<RedisTransport['get']>[0];
  return {
    connect: bounded((client) => client.connect()),
    ping: bounded((client) => client.ping()),
    send: bounded((client, command: string, args: string[]) =>
      client.send(command, args),
    ),
    get: bounded((client, key: Key) => client.get(key)),
    del: bounded((client, ...keys: Key[]) => client.del(...keys)),
    getdel: bounded((client, key: Key) => client.getdel(key)),
    close: () => current.client.close(),
  };
}
