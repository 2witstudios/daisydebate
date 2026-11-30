import {
  drillChecklist,
  drillTargets,
  flyCommand,
  machineStarted,
  onlyMachine,
  parseDrill,
  type Drill,
  type FlyStep,
} from './staging-drill-plan';

/**
 * `bun drill:staging <database|web|realtime> [--hold <seconds>]` (LAUNCH-8.6).
 * The owner's one step: it stops that component's only staging machine with
 * SIGKILL, holds it down, starts it again and times its return. It runs on the
 * owner's own fly login and touches no other app; agents never run it
 * (docs/operations/failure-drills.md).
 */
const iso = () => new Date().toISOString();
const print = (event: string, fields: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ at: iso(), event, ...fields }));

async function fly(drill: Drill, step: FlyStep) {
  const child = Bun.spawn([...flyCommand(drill, step)], {
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const stdout = await new Response(child.stdout).text();
  if ((await child.exited) !== 0)
    throw new Error(`fly ${step.kind} failed; nothing further was run`);
  return stdout;
}

async function ready(url: string) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3_000) });
    return response.status === 200;
  } catch {
    return false;
  }
}

/** Polls readiness each second; the instant it answers, or null by the deadline. */
async function readyBy(url: string, deadlineMs: number) {
  while (performance.now() < deadlineMs) {
    if (await ready(url)) return performance.now();
    await Bun.sleep(1_000);
  }
  return null;
}

async function main() {
  const parsed = parseDrill(Bun.argv.slice(2));
  if (!parsed.ok) {
    console.error(parsed.message);
    process.exitCode = 2;
    return;
  }
  const { drill } = parsed;
  const target = drillTargets[drill.component];
  const machine = onlyMachine(JSON.parse(await fly(drill, { kind: 'list' })));
  if (!machine.ok) {
    console.error(machine.message);
    process.exitCode = 1;
    return;
  }
  console.log(
    `Drill: ${drill.component} (${target.app}), held down ${drill.holdMs / 1_000} s. Watch:`,
  );
  for (const line of drillChecklist(drill)) console.log(`  - ${line}`);
  if (!(await ready(target.ready))) {
    console.error('Refused: the component is not ready before the drill.');
    process.exitCode = 1;
    return;
  }
  const killedAt = performance.now();
  print('drill.killed', { component: drill.component, app: target.app });
  // From the kill on, the machine is started again however the drill ends: a failed
  // fly call, or the owner's Ctrl-C during the hold, never leaves staging down.
  const startAgain = async () => {
    const byProxy = machineStarted(
      JSON.parse(await fly(drill, { kind: 'list' })),
      machine.id,
    );
    if (!byProxy) await fly(drill, { kind: 'start', machine: machine.id });
    return byProxy;
  };
  const restartCommand = flyCommand(drill, {
    kind: 'start',
    machine: machine.id,
  }).join(' ');
  const interrupted = () => {
    console.error(`Interrupted: starting ${target.app} again.`);
    void startAgain()
      .catch(() => console.error(`Start it by hand now: ${restartCommand}`))
      .finally(() => process.exit(130));
  };
  process.once('SIGINT', interrupted);
  let byProxy: boolean;
  try {
    await fly(drill, { kind: 'kill', machine: machine.id });
    await Bun.sleep(drill.holdMs);
    byProxy = await startAgain();
  } catch (error) {
    await startAgain().catch(() =>
      console.error(`Start it by hand now: ${restartCommand}`),
    );
    throw error;
  } finally {
    process.off('SIGINT', interrupted);
  }
  const startedAt = performance.now();
  print('drill.started', {
    heldMs: Math.round(startedAt - killedAt),
    // Started earlier by Fly's proxy on a request: the outage was shorter than the hold.
    startedByProxy: byProxy,
  });
  const back = await readyBy(target.ready, startedAt + 120_000);
  if (back === null) {
    print('drill.unrecovered', { component: drill.component });
    console.error(
      'Not ready 120 s after the start: an incident (docs/operations/failure-drills.md).',
    );
    process.exitCode = 1;
    return;
  }
  print('drill.recovered', {
    component: drill.component,
    readyAfterStartMs: Math.round(back - startedAt),
    readyAfterKillMs: Math.round(back - killedAt),
  });
  console.log(
    'Record the timings and every checklist line on LAUNCH-8.h (Delivery channel).',
  );
}

if (import.meta.main) await main();
