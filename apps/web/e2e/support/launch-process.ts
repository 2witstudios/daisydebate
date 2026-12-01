/** Handles only processes this fixture actually spawns, and theirs on a crash; no foreign PID discovery or service mutation. */
export function createLaunchProcess(input: {
  readonly command: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly ready: () => Promise<boolean>;
  /**
   * A structured log event the process writes once ready: its stdout is then
   * forwarded line by line and readiness also waits for that event.
   */
  readonly readyEvent?: string;
}) {
  let child: ReturnType<typeof Bun.spawn> | null = null;
  let chain = Promise.resolve();
  const serialize = (operation: () => Promise<void>) => {
    const next = chain.then(operation);
    chain = next.catch(() => undefined);
    return next;
  };
  const stop = async () => {
    if (!child) return;
    const owned = child;
    child = null;
    owned.kill('SIGTERM');
    let timer: ReturnType<typeof setTimeout>;
    try {
      await Promise.race([
        owned.exited,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            owned.kill('SIGKILL');
            reject(new Error('Owned proof process did not drain'));
          }, 30000);
        }),
      ]);
    } finally {
      clearTimeout(timer!);
    }
  };
  /** A crash, not a drain: SIGKILL at once, so nothing the process would do on its way out runs. */
  const kill = async () => {
    if (!child) return;
    const owned = child;
    child = null;
    owned.kill('SIGKILL');
    await owned.exited;
  };
  /**
   * A machine's crash: SIGKILL the owned process and every process it started,
   * as stopping its machine does. Only its own descendants, listed before the
   * kill so none it started can outlive it as an orphan.
   */
  const crash = async () => {
    if (!child) return;
    const descendants = descendantsOf(child.pid);
    await kill();
    for (const pid of descendants) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  };
  const start = async () => {
    if (child && child.exitCode === null) return;
    child = Bun.spawn([...input.command], {
      cwd: input.cwd,
      env: input.env,
      stdio: ['ignore', input.readyEvent ? 'pipe' : 'inherit', 'inherit'],
    });
    const announced = input.readyEvent
      ? watchEvent(child.stdout as ReadableStream<Uint8Array>, input.readyEvent)
      : () => true;
    const deadline = performance.now() + 60000;
    for (;;) {
      if (child.exitCode !== null)
        throw new Error('Owned proof process exited before readiness');
      if (announced() && (await input.ready())) return;
      if (performance.now() >= deadline) {
        await stop();
        throw new Error('Owned proof process readiness deadline');
      }
      await Bun.sleep(50);
    }
  };
  return {
    running: () => child !== null && child.exitCode === null,
    start: () => serialize(start),
    stop: () => serialize(stop),
    kill: () => serialize(kill),
    crash: () => serialize(crash),
    restart: () =>
      serialize(async () => {
        await stop();
        await start();
      }),
  };
}

/** Every process `pid` started, and theirs, deepest last (`pgrep -P`). */
function descendantsOf(pid: number): readonly number[] {
  const listed = Bun.spawnSync(['pgrep', '-P', String(pid)]);
  const children = new TextDecoder()
    .decode(listed.stdout)
    .split('\n')
    .map(Number)
    .filter((child) => Number.isSafeInteger(child) && child > 0);
  return children.flatMap((child) => [child, ...descendantsOf(child)]);
}

/** Forwards a child's stdout and reports whether a log line carried `event`. */
function watchEvent(stdout: ReadableStream<Uint8Array>, event: string) {
  let seen = false;
  void (async () => {
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of stdout) {
      process.stdout.write(chunk);
      const lines = (pending + decoder.decode(chunk, { stream: true })).split(
        '\n',
      );
      pending = lines.pop() ?? '';
      seen ||= lines.some((line) => {
        try {
          return (JSON.parse(line) as { event?: unknown }).event === event;
        } catch {
          return false;
        }
      });
    }
  })();
  return () => seen;
}
