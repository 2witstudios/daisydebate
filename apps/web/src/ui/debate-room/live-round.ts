import { instantMs } from '@daisy/clock';
import {
  drawnTopicLabel,
  interjectionWords,
  speechInSentence,
} from '../../features/debate-room/vocabulary';
import {
  microphoneHolders,
  roundControlsAt,
  roundPositionAt,
  type RoundPosition,
} from '@daisy/debate-engine/position';
import {
  postRoundCallEndsAtMs,
  postRoundCallOffered,
} from '../../features/post-round-call/offered';
import { microphoneOpensForClock } from '@daisy/debate-engine/media-grants';
import { isAbsentSeat } from '@daisy/protocol/round';
import { leadSeatOf, speakingSeatsOf } from '@daisy/protocol/format-seating';
import {
  sameSeat,
  sideOfSeat,
  type SeatRef,
  type SideKey,
} from '@daisy/protocol/seats';
import { isNamedSeat, type RoundView } from '@daisy/protocol/round-view';
import { type SegmentType } from '@daisy/protocol/format';
import {
  isLiveRound,
  isRoomSeat,
  isSeat,
  judgeKindOf,
  requestWindowAt,
  sameTeam,
  askerLabel,
  seatsOf,
  type Seat,
} from '../../features/round-runtime/round-reading';
import type { InterjectionKind } from '@daisy/protocol/interjection';
import { sideName } from '../../features/debate-room/seat-names';
import {
  sideToneOf,
  type SpeechSlot,
} from '../../features/debate-room/speeches';
import { judgingBallotsOf } from '../../features/debate-room/judging';
import { judgingClockOf } from '../../features/round-runtime/judging-window';
import type { RoundPhase } from '../../features/debate-room/layout';
import type { RoundSnapshot } from './round';
import { debaterOf, personOf, seatGroupsOf } from './round-seats';

/** This actor's seat in the round room: a debater's, or the moderator's (INTJ-10). */
const roomSeat = (view: RoundView, actorId: string) =>
  view.participants.filter(isRoomSeat).find((p) => p.actorId === actorId);
/** This actor's debater seat: the post-round call is the debaters' (ADR 0127). */
const debaterSeat = (view: RoundView, actorId: string) =>
  view.participants.filter(isSeat).find((p) => p.actorId === actorId);

/**
 * The round room is for a speaking seat of a round that has not ended: a
 * debater, or the moderator, who answers raised hands (INTJ-10). A judge has
 * its own room.
 */
export function isLiveDebater(view: RoundView, actorId: string): boolean {
  const seat = roomSeat(view, actorId);
  // A seat that left the Round is absent from then on, not in its room (TAB-6.8).
  return (
    isLiveRound(view) &&
    seat !== undefined &&
    !(view.checkpoint !== null && isAbsentSeat(view.checkpoint, seat.id))
  );
}

/** The seat, every other competitor seat, and who sits where, as the room shows them. */
const seatingOf = (view: RoundView, seat: Seat) => ({
  self: debaterOf(view.rules, seat),
  others: seatsOf(view)
    .filter((p) => p.id !== seat.id)
    .map((p) => debaterOf(view.rules, p)),
  groups: seatGroupsOf(view.rules),
  people: view.participants.map(personOf),
});

const segmentKind = (type: SegmentType): SpeechSlot['kind'] => {
  switch (type) {
    case 'speech':
      return 'speech';
    case 'cross_ex':
      return 'cross-ex';
    case 'open':
      return 'open';
  }
};

const speechesOf = (view: RoundView): readonly SpeechSlot[] =>
  view.rules.segments.map((segment, index) => ({
    id: `${index}-${segment.key}`,
    code: segment.key,
    name: segment.label,
    lead: leadSeatOf(segment.speak),
    kind: segmentKind(segment.type),
    durationMs: segment.durationMs,
  }));

const positionOf = (view: RoundView, nowMs: number): RoundPosition =>
  roundPositionAt({
    round: view,
    segments: view.segments,
    checkpoint: view.checkpoint,
    rules: view.rules,
    nowMs,
  });

/** Whether this seat's team has the open segment: its speech, or one it shares. */
const speaksIn = (
  view: RoundView,
  open: NonNullable<RoundPosition['openSegment']>,
  seat: SeatRef,
): boolean =>
  open.speak.rights === 'one'
    ? sameTeam(open.lead, seat)
    : speakingSeatsOf(view.rules, open.speak).some((s) => sameTeam(s, seat));

/**
 * Whether this exact seat's microphone is granted now, by the server's own
 * rule (INTX-12, INTJ-3): a speech's seat or an interjection's holder, or a
 * seat a shared segment names, and never a seat that has left. A partner's
 * speech is not their microphone.
 */
const floorHoldersIn = (
  view: RoundView,
  position: RoundPosition,
): readonly string[] => {
  const open = position.openSegment;
  if (position.stage !== 'live' || !open) return [];
  return microphoneHolders(
    view.rules,
    view.participants.filter(isNamedSeat),
    open.sequence,
    position.interjection?.holder?.participantId ?? null,
    view.checkpoint?.absent_participant_ids ?? [],
  );
};
const micGranted = (
  view: RoundView,
  position: RoundPosition,
  seat: Seat,
): boolean => floorHoldersIn(view, position).includes(seat.id);
/**
 * Every seat whose microphone the server's rule grants at `nowMs`, read from
 * this view (FAST-6). It names who is about to be heard; LiveKit's permission
 * alone opens a microphone.
 */
export const floorHoldersAt = (
  view: RoundView,
  nowMs: number,
): readonly string[] =>
  // An unreadable checkpoint names nobody, as the controls read it.
  view.checkpoint === null ? [] : floorHoldersIn(view, positionOf(view, nowMs));

/** The phase of a live segment: your own floor, a floor you share, or someone else's. */
const livePhaseOf = (
  view: RoundView,
  open: NonNullable<RoundPosition['openSegment']>,
  seat: SeatRef,
): RoundPhase => {
  if (!speaksIn(view, open, seat)) return 'opponent-speaking';
  return open.speak.rights === 'one' ? 'own-speech' : 'cross-ex';
};

/** The phase this debater is in, from the derived position. */
function phaseOf(
  view: RoundView,
  position: RoundPosition,
  seat: SeatRef,
): RoundPhase {
  if (position.status !== 'active') return 'waiting';
  if (position.stage === 'awaiting_ballot') return 'judging';
  if (position.stage === 'prep')
    return position.prep?.phase === 'running' &&
      position.prep.side === sideOfSeat(seat)
      ? 'prep'
      : 'waiting';
  const open = position.openSegment;
  if (position.stage !== 'live' || !open) return 'waiting';
  return livePhaseOf(view, open, seat);
}

const segmentClock = (
  open: NonNullable<RoundPosition['openSegment']>,
  seat: SeatRef,
): NonNullable<RoundSnapshot['clock']> => ({
  kind: 'speech',
  label:
    open.type === 'cross_ex'
      ? `Cross-examination · ${sameTeam(open.lead, seat) ? 'You ask' : 'You answer'}`
      : `${open.key} · ${open.label}`,
  remainingMs: open.remainingMs,
});

const prepClock = (
  view: RoundView,
  prep: Extract<NonNullable<RoundPosition['prep']>, { phase: 'running' }>,
  side: SideKey | null,
  micOpens: boolean,
): NonNullable<RoundSnapshot['clock']> => ({
  kind: 'prep',
  label:
    prep.side === side
      ? 'Your prep'
      : `${sideName(view.rules.sides, prep.side)} prep`,
  remainingMs: prep.remainingMs,
  // Prep can run out while the seat talks to themselves, and the other side can hear them then.
  ...(micOpens
    ? { note: 'Your microphone goes live when this prep ends.' }
    : {}),
});

const judgingWindowClock = (
  view: RoundView,
  nowMs: number,
): RoundSnapshot['clock'] => {
  const clock = judgingClockOf(view.waitingOn, nowMs);
  return clock ? { kind: 'judging', ...clock } : null;
};

/** The main clock: the open segment, prep, the countdown, or the first speech's length. */
function clockOf(
  view: RoundView,
  position: RoundPosition,
  seat: Seat,
): RoundSnapshot['clock'] {
  if (position.openSegment) {
    const clock = segmentClock(position.openSegment, seat.seat);
    // An interjection runs on the speech's clock, or stops it; say which beside it.
    const holder = position.interjection?.holder;
    if (!holder) return clock;
    return {
      ...clock,
      note: holder.clockStopped
        ? `The speech clock is stopped during the ${interjectionWords[holder.kind].one}`
        : `The speech clock keeps running during the ${interjectionWords[holder.kind].one}`,
    };
  }
  // Told before it opens, because the other side can hear it from then. The same decision
  // that opens it, so a cross-examination's two seats are both told.
  const micOpens =
    position.nextSegment !== null &&
    microphoneOpensForClock({
      rules: view.rules,
      participants: view.participants.filter(isSeat),
      participantId: seat.id,
      nextSequence: position.nextSegment.sequence,
    });
  if (position.prep?.phase === 'running')
    return prepClock(view, position.prep, sideOfSeat(seat.seat), micOpens);
  if (position.countdownRemainingMs !== null)
    return {
      kind: 'countdown',
      label: 'Starts in',
      remainingMs: position.countdownRemainingMs,
      ...(micOpens
        ? { note: 'Your microphone goes live just before your clock starts.' }
        : {}),
    };
  const first = view.rules.segments[0];
  if (view.status !== 'opening' || !first) return null;
  return {
    kind: 'preview',
    label: `${first.key} · ${first.label}`,
    remainingMs: first.durationMs,
  };
}

/** The lit speech: the one open, else the one prep or the countdown leads to. */
function liveIndexOf(view: RoundView, position: RoundPosition): number {
  if (position.stage === 'awaiting_ballot') return view.rules.segments.length;
  if (position.openSegment) return position.openSegment.sequence;
  if (position.status !== 'active') return -1;
  return position.nextSegment?.sequence ?? -1;
}

const prepOf = (
  view: RoundView,
  position: RoundPosition,
): RoundSnapshot['prep'] => {
  const budget = position.prepBudgetRemainingMs;
  return budget
    ? view.rules.sides.map((side) => ({
        side: side.key,
        label: side.label,
        tone: sideToneOf(view.rules.sides, side.key),
        remainingMs: budget[side.key] ?? 0,
        ended: position.prepExpired,
      }))
    : null;
};

/**
 * The phase, lit speech and clocks at one instant. A Round with no judge
 * seat has no judging window: it finishes unjudged after the speeches
 * (DEC-191). An active round whose
 * checkpoint could not be read has no live position: waiting, nothing lit,
 * no clock, rather than a position guessed from an empty checkpoint.
 */
function liveParts(
  view: RoundView,
  seat: Seat,
  nowMs: number,
): Pick<
  RoundSnapshot,
  | 'phase'
  | 'liveIndex'
  | 'clock'
  | 'prep'
  | 'micLive'
  | 'interjection'
  | 'prepCalled'
> {
  const quiet = {
    micLive: false,
    interjection: null,
    prepCalled: null,
  } as const;
  if (view.status === 'active' && view.checkpoint === null)
    return {
      phase: 'waiting',
      liveIndex: -1,
      clock: null,
      prep: null,
      ...quiet,
    };
  const step = view.opening?.step;
  if (step?.step === 'prep')
    return {
      phase: 'prep',
      liveIndex: -1,
      clock: {
        kind: 'prep',
        label: 'Prep',
        remainingMs: Math.max(0, instantMs(step.endsAt) - nowMs),
      },
      prep: null,
      ...quiet,
    };
  const position = positionOf(view, nowMs);
  const phase = phaseOf(view, position, seat.seat);
  return {
    phase,
    liveIndex: liveIndexOf(view, position),
    clock:
      phase !== 'judging'
        ? clockOf(view, position, seat)
        : judgingWindowClock(view, nowMs),
    prep: prepOf(view, position),
    micLive: micGranted(view, position, seat),
    interjection: interjectionOf(view, position, seat, nowMs),
    prepCalled: prepCalledOf(view, position, seat),
  };
}

/**
 * The open segment's interjections as this seat sees them (INTX-18,
 * INTJ-14): its role, the kind whose words it reads, its own request window,
 * and every countdown, for every seat alike.
 */
function interjectionOf(
  view: RoundView,
  position: RoundPosition,
  seat: Seat,
  nowMs: number,
): RoundSnapshot['interjection'] {
  const interjection = position.interjection;
  const open = position.openSegment;
  if (interjection === null || open === null) return null;
  const holder = interjection.holder;
  const own = interjection.requests.find(
    (request) => request.participantId === seat.id,
  );
  const lapsesInMs = (lapsesAt: string | null) =>
    lapsesAt === null ? null : Math.max(0, instantMs(lapsesAt) - nowMs);
  const owner = open.lead !== null && sameSeat(open.lead, seat.seat);
  // A seat that asks reads its own kind; one that answers reads only the
  // requests the engine lets it grant.
  const { asks, grants } = ownFloorOf(view, seat, nowMs);
  const answering = !owner && grants.length > 0;
  const role: NonNullable<RoundSnapshot['interjection']>['role'] = owner
    ? 'owner'
    : holder?.participantId === seat.id
      ? 'holder'
      : own
        ? 'requesting'
        : answering
          ? 'granter'
          : 'audience';
  const answerable = interjection.requests.filter((request) =>
    grants.includes(request.participantId),
  );
  const kind: InterjectionKind =
    holder?.kind ??
    own?.kind ??
    asks ??
    answerable[0]?.kind ??
    interjection.windows[0]?.kind ??
    'poi';
  const window =
    asks === null ? null : requestWindowAt(interjection, asks, nowMs);
  const name = (id: string) => askerLabel(view, position, id);
  return {
    role,
    kind,
    window: window?.window ?? null,
    opensInMs: window?.opensInMs ?? 0,
    // The owner and a granter read only what they may answer (INTJ-10).
    requests: (owner || answering ? answerable : interjection.requests).map(
      (request) => ({
        participantId: request.participantId,
        name: name(request.participantId),
        kind: request.kind,
        lapsesInMs: lapsesInMs(request.lapsesAt),
      }),
    ),
    ownRequestLapsesInMs: own ? lapsesInMs(own.lapsesAt) : null,
    holder: holder
      ? {
          participantId: holder.participantId,
          name: name(holder.participantId),
          kind: holder.kind,
          remainingMs: holder.remainingMs,
          clockStopped: holder.clockStopped,
        }
      : null,
  };
}

/**
 * What this seat may do about the floor now, from the engine's own options,
 * so the notice and the controls agree: the kind it may ask for (another
 * bench, an excluded speech, a bot speaker), and the requests it may grant.
 */
function ownFloorOf(
  view: RoundView,
  seat: Seat,
  nowMs: number,
): {
  readonly asks: InterjectionKind | null;
  readonly grants: readonly string[];
} {
  if (view.checkpoint === null) return { asks: null, grants: [] };
  const { options } = roundControlsAt({
    round: view,
    rules: view.rules,
    segments: view.segments,
    checkpoint: view.checkpoint,
    nowMs,
    participants: view.participants.filter(isNamedSeat),
    seat,
  });
  return {
    asks:
      options.flatMap(({ command }) =>
        command.type === 'request_floor' ? [command.kind] : [],
      )[0] ?? null,
    grants: options.flatMap(({ command }) =>
      command.type === 'grant_floor' ? [command.requesterParticipantId] : [],
    ),
  };
}

/** Prep called during the live segment, for the segment after it (INTX-2). */
function prepCalledOf(
  view: RoundView,
  position: RoundPosition,
  seat: Seat,
): RoundSnapshot['prepCalled'] {
  const prep = position.prep;
  const open = position.openSegment;
  if (prep?.phase !== 'called' || open === null) return null;
  return {
    side: sideName(view.rules.sides, prep.side),
    own: prep.side === sideOfSeat(seat.seat),
    before: speechInSentence(
      view.rules.segments[open.sequence + 1]?.label ?? 'next speech',
    ),
    after: speechInSentence(open.label),
  };
}

/** A debater of a Round whose post-round call may still be on (ADR 0127). */
export function isCallDebater(
  view: RoundView,
  actorId: string,
  nowMs: number,
): boolean {
  return (
    postRoundCallOffered(view, nowMs) &&
    debaterSeat(view, actorId) !== undefined
  );
}

/**
 * The same room during the post-round call: every speech done, the clock the
 * call's own, and nothing left to command. Null once the call's cap passes.
 */
export function postRoundCallRoundOf(
  view: RoundView,
  actorId: string,
  nowMs: number,
): RoundSnapshot | null {
  const seat = debaterSeat(view, actorId);
  const endsAtMs = postRoundCallEndsAtMs(view);
  if (!seat || endsAtMs === null || nowMs >= endsAtMs) return null;
  const seating = seatingOf(view, seat);
  if (seating.others.length === 0) return null;
  return {
    id: view.id,
    resolution: view.topic ?? drawnTopicLabel,
    competition: view.competitionType,
    phase: 'judging',
    ...seating,
    judge: judgeKindOf(view),
    ballots: null,
    judgingState: null,
    stakes: null,
    speeches: speechesOf(view),
    liveIndex: view.rules.segments.length,
    clock: {
      kind: 'call',
      label: 'Call ends',
      remainingMs: endsAtMs - nowMs,
      note: 'Round over · Not recorded',
    },
    prep: null,
    micLive: true,
    interjection: null,
    prepCalled: null,
    channels: [],
    messages: [],
    agents: [{ id: 'assistant', title: 'Assistant' }],
    agentThreads: {},
    agentPrompts: {},
  };
}

/**
 * One debater's room at one instant, derived from the round's durable
 * snapshot with the same reader the server uses. The mic follows the
 * floor (DEC-97). Floor chat is bound separately to its authorized durable channel.
 */
export function liveRoundOf(
  view: RoundView,
  actorId: string,
  nowMs: number,
): RoundSnapshot | null {
  const seat = roomSeat(view, actorId);
  if (!isLiveRound(view) || !seat) return null;
  const seating = seatingOf(view, seat);
  if (seating.others.length === 0) return null;
  const { phase, ...clocks } = liveParts(view, seat, nowMs);
  return {
    id: view.id,
    resolution: view.topic ?? drawnTopicLabel,
    competition: view.competitionType,
    phase,
    ...seating,
    judge: judgeKindOf(view),
    ballots: judgingBallotsOf(judgeKindOf(view)),
    judgingState: view.waitingOn?.state ?? null,
    stakes: null,
    speeches: speechesOf(view),
    ...clocks,
    channels: [],
    messages: [],
    agents: [{ id: 'assistant', title: 'Assistant' }],
    agentThreads: {},
    agentPrompts: {},
  };
}
