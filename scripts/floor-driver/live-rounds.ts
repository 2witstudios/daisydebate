import type { Waits } from '@daisy/clock';

/**
 * How many Rounds are live at once (FAST-8, FAST-9). A Round is live from its
 * first open speech until it leaves play. Measuring starts only once all N are
 * live, or at the barrier's deadline when some never got there, and the lowest
 * count seen while measuring says whether the cell held N the whole time.
 */
export function createLiveRounds(input: {
  readonly n: number;
  /** When to measure anyway: a cell that never reached N says so, invalid. */
  readonly barrierMs: number;
  /** Stamps the window, on the clock the server's floor_moved lines use. */
  readonly now: () => number;
  readonly waits: Pick<Waits, 'sleep'>;
}) {
  let live = 0;
  let max = 0;
  let minWhileMeasuring: number | null = null;
  let window: { fromMs: number; toMs: number | null } | null = null;
  let release: () => void = () => {};
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stopped = new AbortController();
  const startMeasuring = () => {
    if (window || stopped.signal.aborted) return;
    window = { fromMs: input.now(), toMs: null };
    minWhileMeasuring = live;
    release();
  };
  void input.waits.sleep(input.barrierMs, stopped.signal).then(startMeasuring);
  const measuring = () => window !== null && window.toMs === null;
  return {
    opened() {
      live += 1;
      max = Math.max(max, live);
      if (live >= input.n) startMeasuring();
    },
    closed() {
      live -= 1;
      if (measuring())
        minWhileMeasuring = Math.min(minWhileMeasuring ?? live, live);
    },
    /** Resolves when measuring starts, or when the run stops before it. */
    barrier: () => barrier,
    measuring,
    /** How many Rounds are live now. */
    current: () => live,
    /** Ends the window; Rounds still at the barrier are let go, unmeasured. */
    stop() {
      stopped.abort();
      if (window && window.toMs === null) window.toMs = input.now();
      release();
    },
    summary: () => ({
      live: { max, minWhileMeasuring },
      window:
        window && window.toMs !== null
          ? { fromMs: window.fromMs, toMs: window.toMs }
          : null,
    }),
  };
}
