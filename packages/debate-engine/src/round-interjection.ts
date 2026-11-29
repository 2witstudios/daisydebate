import { instantMs } from '@daisy/clock/instant';
import type { RoundRules } from '@daisy/protocol/format';
import {
  interjectionEndsAtMs,
  policyOfKind,
  type InterjectionKind,
  type InterjectionPolicy,
  type InterjectionRequest,
  type InterjectionState,
  type RequestCooldown,
} from '@daisy/protocol/interjection';
import { segmentDueAtMs } from '@daisy/protocol/segment-end';
import type { ClockSegment, ClockState } from './round-clock-state';
import type { ClockChange, ClockTransition } from './round-clock-transition';

/**
 * Interjections (INTJ-2, INTJ-4, INTJ-5, INTJ-8), as pure time and state.
 * One state machine serves every kind: a seat asks, a granter answers (or
 * the policy grants at once), and a holder shares the floor until they end,
 * the floor's owner resumes, or the kind's maximum passes. Every instant is a
 * stored one, so the same checkpoint at the same instant always moves the
 * same way. A platform incident ends every request and interjection, so no
 * lapse or maximum ever spans a clock stop; a cooldown is wall time.
 */

const iso = (ms: number): string => new Date(ms).toISOString();

type RulesSegment = RoundRules['segments'][number];

/** Whether a policy takes requests in this segment: its coverage, less its exclusions (INTJ-7). */
const covers = (policy: InterjectionPolicy, segment: RulesSegment): boolean => {
  if (policy.except.includes(segment.key)) return false;
  switch (policy.in) {
    case 'one-speaker-speeches':
      return segment.type === 'speech' && segment.speak.rights === 'one';
    case 'speeches':
      return segment.type === 'speech';
    case 'all-segments':
      return true;
  }
};

/** The policies the rules freeze that take requests in this segment. */
export const policiesIn = (
  rules: RoundRules,
  sequence: number,
): readonly InterjectionPolicy[] => {
  const segment = rules.segments[sequence];
  return segment === undefined
    ? []
    : rules.interaction.interjections.filter((policy) =>
        covers(policy, segment),
      );
};

/** The kind's policy if it takes requests in this segment, else null. */
export const policyIn = (
  rules: RoundRules,
  sequence: number,
  kind: InterjectionKind,
): InterjectionPolicy | null =>
  policiesIn(rules, sequence).find((policy) => policy.kind === kind) ?? null;

/**
 * Airtime the open segment's row holds for a stopped clock right now. A
 * stopping interjection raises the row's returned time by its whole maximum
 * when it is granted, so the stored due instant is always an upper bound,
 * and settles it to the time really stopped when it ends (INTJ-5).
 */
const reservedStopMs = (
  state: ClockState,
  rules: RoundRules,
): { readonly grantedAtMs: number; readonly reservedMs: number } | null => {
  const interjection = state.checkpoint.interjection;
  if (interjection.phase !== 'speaking') return null;
  const policy = policyOfKind(
    rules.interaction.interjections,
    interjection.kind,
  );
  return policy?.clock === 'stops'
    ? {
        grantedAtMs: instantMs(interjection.granted_at),
        reservedMs: policy.maxDurationMs,
      }
    : null;
};

/** Whether the speech clock is stopped by the speaking interjection. */
export const clockStoppedBy = (state: ClockState, rules: RoundRules): boolean =>
  reservedStopMs(state, rules) !== null;

/**
 * When the open segment is due if its clock runs again at `atMs`: the
 * stored due, less a stopped interjection's unspent reservation. Yielding and
 * the position read this; the clock itself reads the stored upper bound.
 */
export const liveDueAtMs = (
  state: ClockState,
  rules: RoundRules,
  open: ClockSegment,
  atMs: number,
): number => {
  const stop = reservedStopMs(state, rules);
  const stored = segmentDueAtMs(open);
  return stop === null
    ? stored
    : stored - stop.reservedMs + Math.max(0, atMs - stop.grantedAtMs);
};

/**
 * When requests of a kind open and close in this segment, in its own time,
 * as of `atMs`: the protected start runs from its start plus the airtime it
 * was given back, and the protected end is the last stretch before it is
 * due. A stopped clock counts only the time it has stopped so far, never
 * its unspent reservation, so an early stopping question does not push the
 * window shut for the next asker.
 */
export const requestWindowOf = (
  state: ClockState,
  rules: RoundRules,
  open: ClockSegment,
  policy: InterjectionPolicy,
  atMs: number,
): { readonly opensAtMs: number; readonly closesAtMs: number } => {
  const dueMs = liveDueAtMs(state, rules, open, atMs);
  // The airtime returned so far: the live due's excess over the row's own length.
  const returnedMs = dueMs - open.startedAtMs - open.durationMs;
  return {
    opensAtMs: open.startedAtMs + returnedMs + policy.protectedStartMs,
    closesAtMs: dueMs - policy.protectedEndMs,
  };
};

/** When a standing request sits down by itself: its lapse or the protected end; never under auto grant. */
export const requestLapsesAtMs = (
  state: ClockState,
  rules: RoundRules,
  request: InterjectionRequest,
  policy: InterjectionPolicy,
  open: ClockSegment,
): number | null => {
  if (policy.requestLapseMs === null) return null;
  const lapseMs = instantMs(request.requested_at) + policy.requestLapseMs;
  return Math.min(
    lapseMs,
    requestWindowOf(state, rules, open, policy, lapseMs).closesAtMs,
  );
};

/** Whether this seat asks for the floor now, standing or queued. */
export const isRequesting = (
  interjection: InterjectionState,
  participantId: string,
): boolean => requestOf(interjection, participantId) !== null;

/** This seat's standing or queued request, if any. */
export const requestOf = (
  interjection: InterjectionState,
  participantId: string,
): InterjectionRequest | null => {
  const requests =
    interjection.phase === 'requested'
      ? interjection.requests
      : interjection.phase === 'speaking'
        ? interjection.queue
        : [];
  return requests.find((one) => one.participant_id === participantId) ?? null;
};

/** When this seat may next ask for this kind, if a cooldown still runs at `nowMs`. */
export const cooldownUntilMs = (
  cooldowns: readonly RequestCooldown[],
  participantId: string,
  kind: InterjectionKind,
  nowMs: number,
): number | null => {
  const until = cooldowns.find(
    (one) => one.participant_id === participantId && one.kind === kind,
  )?.until;
  return until !== undefined && instantMs(until) > nowMs
    ? instantMs(until)
    : null;
};

/** Cooldowns still running at `atMs`, with these seats' new ones in place of their old (INTJ-8). */
const withCooldowns = (
  cooldowns: readonly RequestCooldown[],
  started: readonly RequestCooldown[],
  atMs: number,
): readonly RequestCooldown[] => [
  ...cooldowns.filter(
    (one) =>
      instantMs(one.until) > atMs &&
      !started.some(
        (next) =>
          next.participant_id === one.participant_id && next.kind === one.kind,
      ),
  ),
  ...started.filter((one) => instantMs(one.until) > atMs),
];

/** The cooldown a sat-down request earns, under its kind's policy. */
const cooldownFor = (
  request: InterjectionRequest,
  rules: RoundRules,
  fromMs: number,
): RequestCooldown => ({
  participant_id: request.participant_id,
  kind: request.kind,
  until: iso(
    fromMs +
      (policyOfKind(rules.interaction.interjections, request.kind)
        ?.requestCooldownMs ?? 0),
  ),
});

/** The requests in their one total order: database time, then seat (INTJ-2). */
const ordered = (
  requests: readonly InterjectionRequest[],
  rank: (participantId: string) => number,
): readonly InterjectionRequest[] =>
  [...requests].sort(
    (a, b) =>
      instantMs(a.requested_at) - instantMs(b.requested_at) ||
      rank(a.participant_id) - rank(b.participant_id),
  );

const requestedOrNone = (
  requests: readonly InterjectionRequest[],
): InterjectionState =>
  requests.length > 0 ? { phase: 'requested', requests } : { phase: 'none' };

/** The open row's returned airtime, as a change the caller writes onto its row. */
const returnedChange = (sequence: number, returnedMs: number): ClockChange => ({
  kind: 'returned',
  sequence,
  returnedMs,
});

/** The open segment row, if one is live. */
const openRowOf = (state: ClockState): ClockSegment | undefined =>
  state.rows.find((row) => row.endedAtMs === null);

/** A new state for the checkpoint's interjection and cooldowns, and the open row's returned time. */
const settle = (
  state: ClockState,
  next: {
    readonly interjection: InterjectionState;
    readonly cooldowns?: readonly RequestCooldown[];
    readonly returnedMs?: number;
  },
): ClockState => {
  const open = openRowOf(state);
  const { returnedMs } = next;
  return {
    ...state,
    rows:
      returnedMs === undefined || open === undefined
        ? state.rows
        : state.rows.map((row) =>
            row === open ? { ...row, returnedMs } : row,
          ),
    checkpoint: {
      ...state.checkpoint,
      interjection: next.interjection,
      ...(next.cooldowns === undefined
        ? {}
        : { request_cooldowns: next.cooldowns }),
    },
  };
};

/** Who speaks for the record changed: a point's holder is a debater, a bench's or a hand's never is. */
export const recordHolderOf = (
  interjection: InterjectionState,
): string | null =>
  interjection.phase === 'speaking' && interjection.kind === 'poi'
    ? interjection.holder_participant_id
    : null;

/** The speakers change a transition owes the record, if the debater sharing the floor changed. */
const speakersChange = (
  before: InterjectionState,
  after: InterjectionState,
  sequence: number,
  atMs: number,
): readonly ClockChange[] => {
  const was = recordHolderOf(before);
  const now = recordHolderOf(after);
  return was === now
    ? []
    : [{ kind: 'speakers', sequence, atMs, poiHolder: now }];
};

/**
 * A request granted at `atMs`: its seat holds the floor beside its owner. A
 * stopping kind reserves its whole maximum on the speech's row (INTJ-5).
 */
const grantAt = (
  state: ClockState,
  rules: RoundRules,
  request: InterjectionRequest,
  queue: readonly InterjectionRequest[],
  atMs: number,
): ClockTransition => {
  const open = openRowOf(state);
  const before = state.checkpoint.interjection;
  const policy = policyOfKind(rules.interaction.interjections, request.kind);
  const interjection: InterjectionState = {
    phase: 'speaking',
    holder_participant_id: request.participant_id,
    kind: request.kind,
    granted_at: iso(atMs),
    queue,
  };
  const reserving =
    open !== undefined && policy?.clock === 'stops'
      ? open.returnedMs + policy.maxDurationMs
      : undefined;
  return {
    state: settle(state, {
      interjection,
      ...(reserving === undefined ? {} : { returnedMs: reserving }),
    }),
    changes:
      open === undefined
        ? []
        : [
            ...speakersChange(before, interjection, open.sequence, atMs),
            ...(reserving === undefined
              ? []
              : [returnedChange(open.sequence, reserving)]),
          ],
  };
};

/**
 * The speaking interjection ends at `atMs`. A stopped clock is settled to the
 * time really stopped; under auto grant the head of the queue takes the floor
 * at this exact instant (INTJ-4). `clear` drops the queue instead, for a
 * close, a pause or a leave.
 */
const endSpeakingAt = (
  state: ClockState,
  rules: RoundRules,
  atMs: number,
  clear: boolean,
): ClockTransition => {
  const interjection = state.checkpoint.interjection;
  if (interjection.phase !== 'speaking') return { state, changes: [] };
  const open = openRowOf(state);
  const stop = reservedStopMs(state, rules);
  const settledMs =
    stop === null || open === undefined
      ? undefined
      : open.returnedMs -
        stop.reservedMs +
        Math.max(0, atMs - stop.grantedAtMs);
  const ended = settle(state, {
    interjection: { phase: 'none' },
    ...(settledMs === undefined ? {} : { returnedMs: settledMs }),
  });
  const endChanges: readonly ClockChange[] =
    open === undefined
      ? []
      : [
          ...(settledMs === undefined
            ? []
            : [returnedChange(open.sequence, settledMs)]),
        ];
  const [head, ...rest] = clear ? [] : interjection.queue;
  if (head === undefined)
    return {
      state: ended,
      changes: [
        ...(open === undefined
          ? []
          : speakersChange(
              interjection,
              { phase: 'none' },
              open.sequence,
              atMs,
            )),
        ...endChanges,
      ],
    };
  const handed = grantAt(
    { ...ended, checkpoint: { ...ended.checkpoint, interjection } },
    rules,
    head,
    rest,
    atMs,
  );
  return { state: handed.state, changes: [...endChanges, ...handed.changes] };
};

/** The holder or the floor's owner ends the interjection at `atMs`; legality admitted it. */
export const endInterjectionAt = (
  state: ClockState,
  rules: RoundRules,
  atMs: number,
): ClockTransition => endSpeakingAt(state, rules, atMs, false);

/**
 * Everything the segment's interjection held ends at `atMs`, with no
 * cooldown for anyone: a segment close, a pause, a holder's leave or the
 * Round's end. Each of those writes its own speaking record, so only the
 * settled airtime is owed here.
 */
export const clearInterjectionAt = (
  state: ClockState,
  rules: RoundRules,
  atMs: number,
): ClockTransition => {
  const ended = endSpeakingAt(state, rules, atMs, true);
  return {
    state: settle(ended.state, { interjection: { phase: 'none' } }),
    changes: ended.changes.filter((change) => change.kind === 'returned'),
  };
};

/**
 * A seat asks at `nowMs`; legality admitted it. Under auto grant a floor
 * nobody holds is theirs at once and a held one queues them; otherwise they
 * stand until answered (DEC-505).
 */
export const requestFloorAt = (
  state: ClockState,
  rules: RoundRules,
  participantId: string,
  kind: InterjectionKind,
  nowMs: number,
  rank: (participantId: string) => number,
): ClockTransition => {
  const request: InterjectionRequest = {
    participant_id: participantId,
    kind,
    requested_at: iso(nowMs),
  };
  const interjection = state.checkpoint.interjection;
  const auto =
    policyOfKind(rules.interaction.interjections, kind)?.grant === 'auto';
  // A clear floor is an auto-granted asker's at once; any standing request of
  // another kind sits down, as under any grant.
  if (auto && interjection.phase !== 'speaking')
    return grantAt(state, rules, request, [], nowMs);
  if (interjection.phase === 'speaking')
    return {
      state: settle(state, {
        interjection: {
          ...interjection,
          queue: ordered([...interjection.queue, request], rank),
        },
      }),
      changes: [],
    };
  const standing =
    interjection.phase === 'requested' ? interjection.requests : [];
  return {
    state: settle(state, {
      interjection: requestedOrNone(ordered([...standing, request], rank)),
    }),
    changes: [],
  };
};

/** A seat sits back down at `nowMs` and starts its cooldown (INTJ-8). */
export const withdrawRequestAt = (
  state: ClockState,
  rules: RoundRules,
  participantId: string,
  nowMs: number,
): ClockState => {
  const interjection = state.checkpoint.interjection;
  const request = requestOf(interjection, participantId);
  if (request === null) return state;
  const others = (requests: readonly InterjectionRequest[]) =>
    requests.filter((one) => one.participant_id !== participantId);
  return settle(state, {
    interjection:
      interjection.phase === 'speaking'
        ? { ...interjection, queue: others(interjection.queue) }
        : interjection.phase === 'requested'
          ? requestedOrNone(others(interjection.requests))
          : interjection,
    cooldowns: withCooldowns(
      state.checkpoint.request_cooldowns,
      [cooldownFor(request, rules, nowMs)],
      nowMs,
    ),
  });
};

/** A seat that has left takes its requests with it, with no cooldown: the seat is gone. */
export const dropSeatAt = (
  state: ClockState,
  rules: RoundRules,
  participantId: string,
  atMs: number,
): ClockTransition => {
  const interjection = state.checkpoint.interjection;
  if (
    interjection.phase === 'speaking' &&
    interjection.holder_participant_id === participantId
  )
    return clearInterjectionAt(state, rules, atMs);
  const others = (requests: readonly InterjectionRequest[]) =>
    requests.filter((one) => one.participant_id !== participantId);
  return {
    state: settle(state, {
      interjection:
        interjection.phase === 'speaking'
          ? { ...interjection, queue: others(interjection.queue) }
          : interjection.phase === 'requested'
            ? requestedOrNone(others(interjection.requests))
            : interjection,
    }),
    changes: [],
  };
};

/**
 * The granter gives this seat's request the floor at `nowMs`; every other
 * standing request sits down with no cooldown (INTJ-3). Legality admitted it.
 */
export const grantFloorAt = (
  state: ClockState,
  rules: RoundRules,
  requesterId: string,
  nowMs: number,
): ClockTransition => {
  const request = requestOf(state.checkpoint.interjection, requesterId);
  return request === null
    ? { state, changes: [] }
    : grantAt(state, rules, request, [], nowMs);
};

/**
 * The granter declines every request of the kinds they answer at `nowMs`;
 * each requester starts its cooldown (INTJ-8). Others stand.
 */
export const declineRequestsAt = (
  state: ClockState,
  rules: RoundRules,
  kinds: readonly InterjectionKind[],
  nowMs: number,
): ClockState => {
  const interjection = state.checkpoint.interjection;
  if (interjection.phase !== 'requested') return state;
  const declined = interjection.requests.filter((one) =>
    kinds.includes(one.kind),
  );
  return settle(state, {
    interjection: requestedOrNone(
      interjection.requests.filter((one) => !kinds.includes(one.kind)),
    ),
    cooldowns: withCooldowns(
      state.checkpoint.request_cooldowns,
      declined.map((one) => cooldownFor(one, rules, nowMs)),
      nowMs,
    ),
  });
};

/**
 * The next time-driven change to the open segment's interjection, if one is
 * due by `nowMs` and before the segment itself is: a speaking interjection
 * reaching its maximum, or the earliest standing requests lapsing (each
 * starting its cooldown at its own lapse). Null when nothing is due.
 */
export const dueInterjectionChange = (
  state: ClockState,
  rules: RoundRules,
  open: ClockSegment,
  nowMs: number,
): ClockTransition | null => {
  const interjection = state.checkpoint.interjection;
  if (interjection.phase === 'none') return null;
  const speechDue = segmentDueAtMs(open);
  const due = (atMs: number) => atMs <= nowMs && atMs < speechDue;
  if (interjection.phase === 'speaking') {
    const atMs = interjectionEndsAtMs(
      interjection,
      rules.interaction.interjections,
    );
    return atMs !== null && due(atMs)
      ? endSpeakingAt(state, rules, atMs, false)
      : null;
  }
  const lapses = interjection.requests.map((request) => {
    const policy = policyOfKind(rules.interaction.interjections, request.kind);
    return policy === null
      ? Infinity
      : (requestLapsesAtMs(state, rules, request, policy, open) ?? Infinity);
  });
  const atMs = Math.min(...lapses);
  if (!Number.isFinite(atMs) || !due(atMs)) return null;
  const lapsed = interjection.requests.filter((_, i) => lapses[i]! <= atMs);
  return {
    state: settle(state, {
      interjection: requestedOrNone(
        interjection.requests.filter((_, i) => lapses[i]! > atMs),
      ),
      cooldowns: withCooldowns(
        state.checkpoint.request_cooldowns,
        lapsed.map((one) => cooldownFor(one, rules, atMs)),
        atMs,
      ),
    }),
    changes: [],
  };
};

/**
 * Why a stored interjection cannot be true of this segment, or null
 * (INTJ-2): every request and holder lives inside a live segment its kind
 * covers, standing requests are answered by someone, and only an
 * auto-granted kind queues.
 */
export const interjectionFault = (
  interjection: InterjectionState,
  rules: RoundRules,
  sequence: number | null,
): string | null => {
  if (interjection.phase === 'none') return null;
  if (sequence === null)
    return 'An interjection lives only inside a live segment';
  const policies = policiesIn(rules, sequence);
  const covered = (kind: InterjectionKind) =>
    policies.find((policy) => policy.kind === kind) ?? null;
  if (interjection.phase === 'requested')
    return interjection.requests.every(
      (request) => (covered(request.kind)?.grant ?? 'auto') !== 'auto',
    )
      ? null
      : 'A standing request is answered under a policy this segment takes';
  if (covered(interjection.kind) === null)
    return 'An interjection speaks only in a segment its kind takes';
  return interjection.queue.every(
    (request) => covered(request.kind)?.grant === 'auto',
  )
    ? null
    : 'Only an auto-granted kind queues behind a holder';
};
