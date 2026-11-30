import { afterMs, type Waits } from '@daisy/clock';
import type { RedisTransport } from './transport';

/**
 * How long one Redis command may take, its connect included (LAUNCH-8.8a). A
 * Redis that is connected but answers nothing is then refused like one that
 * is gone, so no request waits on expendable state for longer than this.
 */
export const REDIS_COMMAND_DEADLINE_MS = 1_000;

/** A Redis command that did not answer within its deadline. */
export class RedisCommandTimedOut extends Error {
  constructor() {
    super('Redis command timed out');
    this.name = 'RedisCommandTimedOut';
  }
}

/**
 * Every command on `dial`'s connection, bounded by `deadlineMs` on injected
 * time. A command past its deadline abandons its connection: a stalled
 * connection may yet answer the command it lost, and that answer must never
 * reach a later command. The next command dials afresh. A dial that returns
 * the same client (an injected one) keeps it.
 */
export function withCommandDeadline(input: {
  readonly dial: () => RedisTransport;
  readonly waits: Waits;
  readonly deadlineMs: number;
}): RedisTransport {
  let current = input.dial();
  const bounded =
    <A extends unknown[], T>(
      call: (client: RedisTransport, ...args: A) => Promise<T>,
    ) =>
    (...args: A): Promise<T> => {
      const client = current;
      let cancel = () => {};
      const expired = new Promise<never>((_, reject) => {
        cancel = afterMs(input.waits, input.deadlineMs, () => {
          if (current === client) {
            current = input.dial();
            if (current !== client) client.close();
          }
          reject(new RedisCommandTimedOut());
        });
      });
      // Called inside the chain: a method that throws at once rejects here and
      // clears the deadline, never leaving it to abandon a healthy connection.
      return Promise.race([
        Promise.resolve().then(() => call(client, ...args)),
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
    close: () => current.close(),
  };
}
