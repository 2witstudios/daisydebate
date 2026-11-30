import {
  FLOOR_GOVERNANCE_LAPSE_MS,
  FLOOR_OUTAGE_BOUND_MS,
} from '@daisy/protocol/floor-guard';
import { roundIncidentPolicy } from '@daisy/protocol/round-incident-policy';

/**
 * The owner's staging failure drills (LAUNCH-8.6, docs/operations/failure-drills.md):
 * one component's only machine stopped, held down, started again. Pure: the
 * targets, the only fly commands a drill may run, and what to watch. The owner
 * runs it on their own fly login; no agent and no workflow runs it.
 */
export const drillComponents = ['database', 'web', 'realtime'] as const;
export type DrillComponent = (typeof drillComponents)[number];

/** How long a component stays down when no hold is given: inside the recovery bound. */
export const DEFAULT_HOLD_MS = 30_000;
/** The longest hold a drill accepts. */
const MAX_HOLD_MS = 300_000;

type Target = {
  /** The staging Fly app, and the only one this component's drill touches. */
  readonly app: string;
  /** Where readiness is read from outside: what answers only once the component is back. */
  readonly ready: string;
  /** Fly's proxy starts the machine again on the next request (`auto_start_machines`). */
  readonly startsOnRequest: boolean;
  /**
   * About how long after its start web governs again: Postgres boots and web
   * reconnects (about 20 s), or web boots and renews (readiness p95 9.28 s,
   * deploy-staging "Always-on behavior"). Zero for realtime, which governs nothing.
   */
  readonly backAfterStartMs: number;
};

const webReady = 'https://daisy-debate-staging.fly.dev/api/health/ready';

export const drillTargets: Readonly<Record<DrillComponent, Target>> = {
  // Web's readiness answers only while Postgres does, so it reads the database's return.
  database: {
    app: 'daisy-debate-staging-db',
    ready: webReady,
    startsOnRequest: false,
    backAfterStartMs: 20_000,
  },
  web: {
    app: 'daisy-debate-staging',
    ready: webReady,
    startsOnRequest: true,
    backAfterStartMs: 10_000,
  },
  realtime: {
    app: 'daisy-debate-staging-realtime',
    ready: 'https://daisy-debate-staging-realtime.fly.dev/health/ready',
    startsOnRequest: true,
    backAfterStartMs: 0,
  },
};

export type Drill = {
  readonly component: DrillComponent;
  readonly holdMs: number;
};

const usage =
  'bun drill:staging <database|web|realtime> [--hold <seconds>] (docs/operations/failure-drills.md)';

/** The drill the owner asked for, or why it is refused. */
export function parseDrill(
  argv: readonly string[],
):
  | { readonly ok: true; readonly drill: Drill }
  | { readonly ok: false; readonly message: string } {
  const [component, ...rest] = argv;
  if (!drillComponents.includes(component as DrillComponent))
    return { ok: false, message: usage };
  if (rest.length === 0)
    return {
      ok: true,
      drill: {
        component: component as DrillComponent,
        holdMs: DEFAULT_HOLD_MS,
      },
    };
  const [flag, value, ...extra] = rest;
  const seconds = Number(value);
  if (
    flag !== '--hold' ||
    extra.length > 0 ||
    !/^\d+$/.test(value ?? '') ||
    seconds < 1 ||
    seconds * 1_000 > MAX_HOLD_MS
  )
    return { ok: false, message: usage };
  return {
    ok: true,
    drill: { component: component as DrillComponent, holdMs: seconds * 1_000 },
  };
}

/** The only fly commands a drill runs: list, stop with SIGKILL, and start, on its own app. */
export type FlyStep =
  | { readonly kind: 'list' }
  | { readonly kind: 'kill'; readonly machine: string }
  | { readonly kind: 'start'; readonly machine: string };

const machineId = /^[0-9a-f]{6,32}$/;

export function flyCommand(drill: Drill, step: FlyStep): readonly string[] {
  const { app } = drillTargets[drill.component];
  switch (step.kind) {
    case 'list':
      return ['fly', 'machines', 'list', '-a', app, '--json'];
    case 'kill':
    case 'start': {
      if (!machineId.test(step.machine))
        throw new Error('Refused: not a Fly machine id');
      return step.kind === 'kill'
        ? [
            'fly',
            'machine',
            'stop',
            step.machine,
            '-a',
            app,
            '--signal',
            'SIGKILL',
          ]
        : ['fly', 'machine', 'start', step.machine, '-a', app];
    }
  }
}

/** The one started machine a single-machine app runs, or why the drill will not touch it. */
export function onlyMachine(
  listed: unknown,
):
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly message: string } {
  if (!Array.isArray(listed))
    return { ok: false, message: 'fly machines list did not answer a list' };
  const started = listed.filter(
    (machine): machine is { id: string; state: string } =>
      typeof machine === 'object' &&
      machine !== null &&
      typeof (machine as { id?: unknown }).id === 'string' &&
      (machine as { state?: unknown }).state === 'started',
  );
  if (started.length !== 1)
    return {
      ok: false,
      message: `Refused: the drill expects exactly one started machine, and found ${started.length}. It is for single-machine staging; take any other shape to the point guard.`,
    };
  return { ok: true, id: started[0]!.id };
}

/** Whether the drilled machine is running again (Fly's proxy may have started it on a request). */
export function machineStarted(listed: unknown, id: string): boolean {
  return (
    Array.isArray(listed) &&
    listed.some(
      (machine) =>
        typeof machine === 'object' &&
        machine !== null &&
        (machine as { id?: unknown }).id === id &&
        (machine as { state?: unknown }).state === 'started',
    )
  );
}

/** How far either side of the bound a boot's spread leaves the outcome open. */
const OUTCOME_MARGIN_MS = 10_000;

/**
 * What a database or web drill should do to the live Round. The lapse begins
 * about 5 s after the stop, and governance returns once the component is back
 * after its start, so the hold lasts about hold + boot − lapse. Within the
 * margin of the bound either outcome is right, and the owner records which.
 */
export function drillOutcome(drill: Drill): 'resumes' | 'ends' | 'either' {
  const heldMs =
    drill.holdMs +
    drillTargets[drill.component].backAfterStartMs -
    FLOOR_GOVERNANCE_LAPSE_MS;
  const bound = roundIncidentPolicy.recoveryBoundMs;
  if (heldMs >= bound + OUTCOME_MARGIN_MS) return 'ends';
  return heldMs <= bound - OUTCOME_MARGIN_MS ? 'resumes' : 'either';
}

const s = (ms: number) => `${Math.round(ms / 1_000)} s`;

/** What the owner watches during the drill, and the times the product promises. */
export function drillChecklist(drill: Drill): readonly string[] {
  const { holdMs } = drill;
  const lapse = s(FLOOR_GOVERNANCE_LAPSE_MS);
  const bound = roundIncidentPolicy.recoveryBoundMs;
  const countdown = s(roundIncidentPolicy.resumeCountdownMs);
  const outcome = {
    ends: `This hold leaves web ungoverned past the ${s(bound)} recovery bound: once web governs again the Round ENDS as the platform's (abandoned, refunded, no rating). Expect it.`,
    resumes: `Once web governs again: a ${countdown} countdown, then the same speech resumes with the lost time returned (its clock jumps back up).`,
    either: `This hold puts web's return near the ${s(bound)} recovery bound: the Round either resumes after a ${countdown} countdown or ENDS as the platform's, by whether web governed again within ${s(bound)} of the lapse. Both are right; record which, with the lapse and return instants from the logs.`,
  }[drillOutcome(drill)];
  const held = [
    `Within ${s(FLOOR_OUTAGE_BOUND_MS)}: the speaker's microphone (and every camera) is closed by the floor guard.`,
    `The Round's clock stops at the lapse, ${lapse} after web last renewed: the speech must not run on.`,
    outcome,
    'No seat is ruled absent and nobody forfeits.',
    'Logs: round.incident.opened (and an operator alert in Sentry); then round.media.floor_resumed.',
  ];
  switch (drill.component) {
    case 'database':
      return [
        'Have a two-account Round live, mid-speech, on beta.daisydebate.com.',
        'Both pages show "Reconnecting to the round" within about 5 s; LiveKit audio stays connected.',
        ...held,
        `Web's readiness fails while Postgres is stopped and returns within about 20 s of the start, ${s(holdMs)} after the stop.`,
      ];
    case 'web':
      return [
        'Have a two-account Round live, mid-speech, on beta.daisydebate.com.',
        'Both pages show "Reconnecting to the round"; LiveKit audio stays connected until the guard closes it.',
        ...held,
        `Fly's proxy may start web again on the next request before ${s(holdMs)}; readiness then passes within about 10 s of the start.`,
      ];
    case 'realtime':
      return [
        'Have a two-account Round live, mid-speech, on beta.daisydebate.com.',
        'The Round is untouched: no hold, no notice, the clock runs, microphones stay as they were.',
        'Pages keep current by reading the Round every 5 s while the socket is down.',
        "Fly's proxy may start realtime again on the next socket attempt.",
        'After realtime is ready, each page reconnects within 30 s (jittered backoff) and re-reads the Round.',
        'No seat is ruled absent: attendance excuses the span as realtime_stale.',
      ];
  }
}
