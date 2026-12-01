import { assert, setupRitewayBun, test } from 'riteway/bun';
import { mountBrowserClient } from '../test-support/browser-client.test-support';
import type * as Client from './purchase-confirming.test-support';

setupRitewayBun();

test('back from Checkout, the page re-reads every 3 s and says plainly at 90 s that confirmation is late', async () => {
  const timers = new Map<
    number,
    { run: () => void; ms: number; every: boolean }
  >();
  let next = 0;
  const { act, createElement, root, Confirming, container } =
    await mountBrowserClient<typeof Client>(
      Bun.resolveSync('./purchase-confirming.test-support', import.meta.dir),
      {
        setTimeout: (run: () => void, ms: number) => {
          timers.set(++next, { run, ms, every: false });
          return next;
        },
        clearTimeout: (id: number) => void timers.delete(id),
        setInterval: (run: () => void, ms: number) => {
          timers.set(++next, { run, ms, every: true });
          return next;
        },
        clearInterval: (id: number) => void timers.delete(id),
        // What Next's router module reads at load.
        process: { env: {} },
        self: { requestIdleCallback: () => 0, cancelIdleCallback: () => {} },
        performance,
        URL,
        URLSearchParams,
      },
    );
  let refreshes = 0;
  /** Runs every timer armed for exactly `ms`, as the clock reaching it would. */
  const elapse = (ms: number) =>
    act(async () => {
      for (const [id, timer] of [...timers]) {
        if (timer.ms !== ms) continue;
        if (!timer.every) timers.delete(id);
        timer.run();
      }
    });
  await act(async () =>
    root.render(createElement(Confirming, { refreshed: () => refreshes++ })),
  );
  const armed = [...timers.values()]
    .map(({ ms, every }) => `${every ? 'every' : 'after'} ${ms}`)
    .sort();
  const first = container.textContent;
  await elapse(3_000);
  await elapse(3_000);
  const beforeLate = refreshes;
  await elapse(90_000);
  const late = container.textContent;
  const cadenceAfterLate = [...timers.values()].filter((t) => t.every).length;
  await elapse(3_000);
  await act(async () => root.unmount());
  assert({
    given:
      'the return page mounted, two 3-second ticks, the 90-second deadline, then another tick',
    should:
      'arm one 3 s cadence and one 90 s wait, refresh on each tick, then say confirmation is late and stop refreshing',
    actual: {
      armed,
      first: first?.includes('Your purchase is being checked.'),
      beforeLate,
      late: late?.includes('Payment is taking longer than usual to confirm.'),
      cadenceAfterLate,
      refreshes,
      left: timers.size,
    },
    expected: {
      armed: ['after 90000', 'every 3000'],
      first: true,
      beforeLate: 2,
      late: true,
      cadenceAfterLate: 0,
      refreshes: 2,
      left: 0,
    },
  });
});
