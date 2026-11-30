import { instantMs } from '@daisy/clock/instant';
import { isRoundRunning } from '@daisy/protocol/round';
import type {
  PlatformIncidentCause,
  RoundIncident,
} from '@daisy/protocol/round';
import type { RoundRules } from '@daisy/protocol/format';
import {
  abandonedLifecycle,
  debateHasEnded,
  type ClockState,
} from './round-clock-state';
import {
  closeClockSegment,
  type ClockTransition,
} from './round-clock-transition';
import { clearInterjectionAt } from './round-interjection';

/**
 * A platform incident (ADR 0110): the server saw the media platform fail and
 * holds the Round\x27s clock. These are the only ways that hold changes, and no
 * player input reaches any of them. Every event is defined from every phase;
 * one that means nothing there leaves the state as it was.
 */
export type IncidentEvent =
  | {
      readonly kind: 'pause';
      readonly atMs: number;
      readonly cause: PlatformIncidentCause;
      /** The end of the holder\x27s last confirmed audio, if any was confirmed. */
      readonly confirmedUntilMs: number | null;
    }
  | {
      readonly kind: 'begin_resume';
      readonly atMs: number;
      readonly countdownMs: number;
    }
  | { readonly kind: 'end'; readonly atMs: number };

const iso = (ms: number) => new Date(ms).toISOString();
const openRow = (state: ClockState) =>
  state.rows.find((row) => row.endedAtMs === null);
const stay = (state: ClockState): ClockTransition => ({ state, changes: [] });
// A new room needs capture again, so a start gate from before the hold is spent.
const withIncident = (
  state: ClockState,
  incident: RoundIncident,
): ClockState => ({
  ...state,
  checkpoint: { ...state.checkpoint, incident, start_gate: null },
});

/**
 * A speech resumes from confirmed audio, never before it started, never before it
 * last resumed from a hold (that time was handed back already), and never after
 * the pause.
 */
const resumePointOf = (
  state: ClockState,
  event: Extract<IncidentEvent, { kind: 'pause' }>,
): number | null => {
  const open = openRow(state);
  if (open === undefined) return null;
  const runningSince = state.checkpoint.clock_stops.reduce((since, stop) => {
    const resumedMs = instantMs(stop.to);
    return resumedMs <= event.atMs ? Math.max(since, resumedMs) : since;
  }, open.startedAtMs);
  // A pause from just before the speech opened (a step can run its read past a
  // lapse) still resumes from the speech's start, never before it.
  return Math.max(
    open.startedAtMs,
    Math.min(
      event.atMs,
      Math.max(event.confirmedUntilMs ?? runningSince, runningSince),
    ),
  );
};

const pause = (
  state: ClockState,
  rules: RoundRules,
  event: Extract<IncidentEvent, { kind: 'pause' }>,
): ClockTransition => {
  const { status } = state.lifecycle;
  if (!isRoundRunning(status) || debateHasEnded(state, rules.segments.length))
    return stay(state);
  const pointMs = resumePointOf(state, event);
  const open = openRow(state);
  // The hold ends every request and interjection: the segment resumes as its
  // owner's alone, and nobody's wait spans the stop. A stopped clock is
  // settled at the resume point, which the incident then hands back.
  const cleared = clearInterjectionAt(state, rules, pointMs ?? event.atMs);
  const held = withIncident(cleared.state, {
    phase: 'paused',
    since: iso(event.atMs),
    cause: event.cause,
    resume_point: pointMs === null ? null : iso(pointMs),
  });
  return {
    state: held,
    changes: [
      ...cleared.changes,
      ...(open !== undefined && pointMs !== null
        ? [{ kind: 'stop' as const, sequence: open.sequence, atMs: pointMs }]
        : []),
      {
        kind: 'incident',
        change: {
          kind: 'opened',
          since: iso(event.atMs),
          cause: event.cause,
          resumePoint: pointMs === null ? null : iso(pointMs),
        },
      },
    ],
  };
};

const beginResume = (
  state: ClockState,
  event: Extract<IncidentEvent, { kind: 'begin_resume' }>,
): ClockTransition => {
  const { incident } = state.checkpoint;
  if (incident.phase !== 'paused') return stay(state);
  return stay(
    withIncident(state, {
      ...incident,
      phase: 'resuming',
      until: iso(event.atMs + event.countdownMs),
    }),
  );
};

/**
 * A second failure during the countdown holds the same incident again, from the same
 * instants, under the cause that failed now: that failure's rule owns the resume, so a
 * media failure during a control hold's countdown is never resumed by the clock alone.
 */
const pauseAgain = (
  state: ClockState,
  event: Extract<IncidentEvent, { kind: 'pause' }>,
): ClockTransition => {
  const { incident } = state.checkpoint;
  if (incident.phase !== 'resuming') return stay(state);
  return stay(
    withIncident(state, {
      phase: 'paused',
      since: incident.since,
      cause: event.cause,
      resume_point: incident.resume_point,
    }),
  );
};

const end = (
  state: ClockState,
  rules: RoundRules,
  event: Extract<IncidentEvent, { kind: 'end' }>,
): ClockTransition => {
  const { incident } = state.checkpoint;
  if (incident.phase === 'none') return stay(state);
  const open = openRow(state);
  const closed =
    open !== undefined && incident.resume_point !== null
      ? closeClockSegment(
          state,
          rules,
          open.sequence,
          instantMs(incident.resume_point),
        )
      : stay(state);
  return {
    state: {
      lifecycle: abandonedLifecycle(state.lifecycle, event.atMs),
      rows: closed.state.rows,
      checkpoint: {
        ...closed.state.checkpoint,
        prep: { phase: 'idle' },
        interjection: { phase: 'none' },
        incident: { phase: 'none' },
        clock_stops: [
          ...state.checkpoint.clock_stops,
          { from: incident.since, to: iso(event.atMs) },
        ],
      },
    },
    changes: [
      ...closed.changes,
      {
        kind: 'incident',
        change: { kind: 'ended', at: iso(event.atMs) },
      },
    ],
  };
};

const transitions: Readonly<
  Record<
    RoundIncident['phase'],
    Readonly<{
      [K in IncidentEvent['kind']]: (
        state: ClockState,
        rules: RoundRules,
        event: Extract<IncidentEvent, { kind: K }>,
      ) => ClockTransition;
    }>
  >
> = {
  none: { pause, begin_resume: stay, end: stay },
  paused: {
    pause: stay,
    begin_resume: (state, _rules, event) => beginResume(state, event),
    end,
  },
  resuming: {
    pause: (state, _rules, event) => pauseAgain(state, event),
    begin_resume: stay,
    end,
  },
};

/** The one way a platform incident changes a Round; pure and total. */
export const incidentTransition = (
  state: ClockState,
  rules: RoundRules,
  event: IncidentEvent,
): ClockTransition => {
  if (!isRoundRunning(state.lifecycle.status)) return stay(state);
  const row = transitions[state.checkpoint.incident.phase];
  switch (event.kind) {
    case 'pause':
      return row.pause(state, rules, event);
    case 'begin_resume':
      return row.begin_resume(state, rules, event);
    case 'end':
      return row.end(state, rules, event);
  }
};

/**
 * The countdown has ended: the speech gets back the time from its resume point
 * to this instant, and the clock runs. Applied by the clock itself at the
 * instant it was due, so a late tick cannot shorten or lengthen anything.
 */
export const resumeIfDue = (
  state: ClockState,
  nowMs: number,
): ClockTransition => {
  const { incident, clock_stops: stops } = state.checkpoint;
  if (
    !isRoundRunning(state.lifecycle.status) ||
    incident.phase !== 'resuming' ||
    nowMs < instantMs(incident.until)
  )
    return stay(state);
  const untilMs = instantMs(incident.until);
  const open = openRow(state);
  // The time handed back to the open speech, from its resume point to now.
  const sinceResumeMs =
    open !== undefined && incident.resume_point !== null
      ? untilMs - instantMs(incident.resume_point)
      : null;
  const returned =
    open !== undefined && sinceResumeMs !== null
      ? open.returnedMs + sinceResumeMs
      : null;
  return {
    state: {
      ...state,
      rows: state.rows.map((row) =>
        row === open && returned !== null
          ? { ...row, returnedMs: returned }
          : row,
      ),
      checkpoint: {
        ...state.checkpoint,
        incident: { phase: 'none' },
        clock_stops: [...stops, { from: incident.since, to: incident.until }],
      },
    },
    changes: [
      ...(open !== undefined && returned !== null
        ? [
            {
              kind: 'resume' as const,
              sequence: open.sequence,
              atMs: untilMs,
              returnedMs: returned,
            },
          ]
        : []),
      {
        kind: 'incident',
        change: {
          kind: 'resumed',
          at: incident.until,
          returnedMs: sinceResumeMs ?? 0,
        },
      },
    ],
  };
};
