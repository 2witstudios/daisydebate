import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

/**
 * Whether a reconcile pass holds this Round's media session now, as a Bun
 * process reads it from the slot's database (Node stays the browser driver).
 */
export function watchFloorLease(roundId: string) {
  const child = spawn(
    'bun',
    [resolve(import.meta.dirname, 'floor-lease-probe-process.ts'), roundId],
    {
      cwd: resolve(import.meta.dirname, '../../../..'),
      env: process.env,
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
  let held: boolean | null = null;
  const waiters = new Set<{
    readonly want: boolean;
    readonly settle: () => void;
  }>();
  createInterface({ input: child.stdout }).on('line', (line) => {
    held = (JSON.parse(line) as { held: boolean }).held;
    for (const waiter of waiters)
      if (waiter.want === held) {
        waiters.delete(waiter);
        waiter.settle();
      }
  });
  return {
    held: () => held === true,
    /** Resolves once the lease is (or is not) held, or fails after `timeoutMs`. */
    until: (want: boolean, timeoutMs = 10_000) =>
      held === want
        ? Promise.resolve()
        : new Promise<void>((settle, refuse) => {
            const timer = setTimeout(() => {
              waiters.delete(waiter);
              refuse(new Error(`The session lease never became ${want}`));
            }, timeoutMs);
            const waiter = {
              want,
              settle: () => {
                clearTimeout(timer);
                settle();
              },
            };
            waiters.add(waiter);
          }),
    stop: () => {
      child.stdin.end();
      child.kill();
    },
  };
}
