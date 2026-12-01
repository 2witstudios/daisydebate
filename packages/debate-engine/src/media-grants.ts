import { instantMs, tryInstantMs } from '@daisy/clock/instant';
import type { RoundCommandAuthority } from '@daisy/protocol/round-command';
import type {
  RoundParticipantSeat,
  RoundPosition,
} from '@daisy/protocol/runtime';
import type { RoundRules } from '@daisy/protocol/format';
import { conversational } from '@daisy/protocol/runtime';
import { isJudgeSeat } from '@daisy/protocol/seats';
import { isRoundRunning } from '@daisy/protocol/round';
import { noPostRoundCall } from '@daisy/protocol/post-round-call';
import { roundStartPolicy } from '@daisy/protocol/round-start-policy';
import { broadcastPhase } from './broadcast-phase';
import { mediaWindowClosed } from './media-window';
import { microphoneHolders, speakingParticipants } from './round-speaking';
import { policyIn } from '@daisy/protocol/interjection-coverage';
import { phasePrivateAt } from './stage-capture';

export type RoundMediaGrants = {
  readonly publish: readonly ('camera' | 'microphone')[];
  readonly subscribe: boolean;
  readonly hidden: boolean;
  readonly capture: false;
};

// A judge stays hidden even when denied; a revocation must never reveal it.
const denied = (hidden = false): RoundMediaGrants => ({
  publish: [],
  subscribe: false,
  hidden,
  capture: false,
});

type MediaGrantInput = {
  readonly participants: RoundCommandAuthority['participants'];
  readonly participantId: string;
  readonly rules: RoundRules;
  readonly position: RoundPosition;
  readonly now: string;
  readonly finalSegmentEndedAt: string | null;
  /**
   * Read-only input from the Broadcast: its observer has not yet been revoked,
   * so private conversation must wait. Speech is unaffected (ADR 0099).
   * Covers a Recording's own observer as well as a Broadcast's.
   */
  readonly conversationHeld?: boolean;
  /** A Broadcast's observer alone: a private phase's cameras wait for that one. */
  readonly cameraHeld?: boolean;
  /** Pre-round prep is private: nobody publishes, and media reopens at the countdown. */
  readonly inPreRoundPrep: boolean;
};
const withinMediaWindow = (input: MediaGrantInput) => {
  if (input.position.stage !== 'awaiting_ballot') return true;
  const finalEnd = tryInstantMs(input.finalSegmentEndedAt);
  return (
    finalEnd !== undefined &&
    instantMs(input.now) >= finalEnd &&
    !mediaWindowClosed({
      sourceVoided: false,
      status: input.position.status,
      now: input.now,
      finalSegmentEndedAt: input.finalSegmentEndedAt,
      postRoundCall: noPostRoundCall(input.position.status),
    })
  );
};
const speakingNow = (input: MediaGrantInput) => {
  const open = input.position.openSegment;
  if (!open) return false;
  const now = instantMs(input.now);
  return (
    now >= instantMs(open.startedAt) &&
    now < instantMs(open.endsAt) &&
    holdsTheFloor(input)
  );
};
/** Whose microphone the open segment opens, with any interjection's holder, whatever the clock says. */
const holdsTheFloor = (input: MediaGrantInput) => {
  const open = input.position.openSegment;
  return (
    open !== null &&
    input.rules.segments[open.sequence]?.key === open.key &&
    microphoneHolders(
      input.rules,
      input.participants,
      open.sequence,
      input.position.interjection?.holder?.participantId ?? null,
    ).includes(input.participantId)
  );
};
/**
 * A judge on a bench (INTJ-9, DEC-506): in a format whose rules freeze a
 * bench policy, seated judges are seen through every segment it covers and
 * heard only while their own interjection speaks. A judge holding a raised
 * hand is heard, and seen, for as long as they hold it (DEC-507). Everywhere
 * else a judge stays hidden and subscribe-only (DEC-98).
 */
const judgeGrants = (input: MediaGrantInput): RoundMediaGrants => {
  const open = input.position.openSegment;
  const onBench =
    open !== null &&
    input.position.incident.phase === 'none' &&
    input.rules.segments[open.sequence]?.key === open.key &&
    policyIn(input.rules, open.sequence, 'bench') !== null;
  const holding =
    input.position.incident.phase === 'none' && speakingNow(input);
  return {
    publish: publishSources((onBench || holding) && cameraOpen(input), holding),
    subscribe: true,
    hidden: !(onBench || holding),
    capture: false,
  };
};
/** Closed only while a private phase's video could still reach a Broadcast. */
const cameraOpen = (input: MediaGrantInput) =>
  !(
    input.cameraHeld === true &&
    phasePrivateAt(
      broadcastPhase(input.position, input.rules.segments.length - 1),
      instantMs(input.now),
    )
  );
/**
 * The next human speaker, just before their clock. Their microphone opens now, so capture
 * has it when the clock starts. Only the seat's own clock tells them to speak, and only
 * speech inside the interval is ever credited.
 */
export const microphoneOpensForClock = (input: {
  readonly rules: RoundRules;
  readonly participants: readonly (RoundParticipantSeat & {
    readonly kind: string;
  })[];
  readonly participantId: string;
  readonly nextSequence: number;
}) => {
  const seat = input.participants.find(
    (participant) => participant.id === input.participantId,
  );
  return (
    seat?.kind === 'human' &&
    speakingParticipants(
      input.rules,
      input.participants,
      input.nextSequence,
      null,
    ).includes(input.participantId)
  );
};
const opensForClock = (input: MediaGrantInput) => {
  const { nextSegment: next, countdownRemainingMs: left } = input.position;
  return (
    next !== null &&
    left !== null &&
    left <= roundStartPolicy.microphoneLeadMs &&
    microphoneOpensForClock({ ...input, nextSequence: next.sequence })
  );
};
const publishSources = (
  camera: boolean,
  microphone: boolean,
): RoundMediaGrants['publish'] => [
  ...(camera ? ['camera' as const] : []),
  ...(microphone ? ['microphone' as const] : []),
];

/** Fresh authoritative seats and a server-ticked position; never a browser clock or timetable. */
export function mediaGrants(input: MediaGrantInput): RoundMediaGrants {
  const { position } = input;
  const seat = input.participants.find(
    (participant) => participant.id === input.participantId,
  );
  if (
    !seat?.eligible ||
    tryInstantMs(input.now) === undefined ||
    !isRoundRunning(position.status) ||
    !withinMediaWindow(input)
  )
    return denied(seat !== undefined && isJudgeSeat(seat.seat));
  if (isJudgeSeat(seat.seat)) {
    if (seat.kind !== 'human' || input.inPreRoundPrep)
      return { publish: [], subscribe: true, hidden: true, capture: false };
    return judgeGrants(input);
  }
  if (input.inPreRoundPrep)
    return {
      publish: [],
      subscribe: seat.kind === 'human',
      hidden: false,
      capture: false,
    };
  // In a platform incident the clock is stopped and only the speaker's microphone stays
  // open: the Round resumes once capture confirms it hears that track, and only speech
  // inside the reopened interval is ever credited.
  const microphone =
    position.prep === null &&
    (position.incident.phase === 'none'
      ? (conversational(position) && input.conversationHeld !== true) ||
        speakingNow(input) ||
        opensForClock(input)
      : holdsTheFloor(input));
  return {
    publish: publishSources(
      seat.kind === 'human' && cameraOpen(input),
      microphone,
    ),
    subscribe: seat.kind === 'human',
    hidden: false,
    capture: false,
  };
}

/** Permissions are sets: source ordering must not cause redundant vendor writes. */
export function changedMediaGrants<
  T extends { readonly identity: string; readonly grants: RoundMediaGrants },
>(current: readonly T[], desired: readonly T[]): readonly T[] {
  return desired.filter((next) => {
    const previous = current.find(
      (entry) => entry.identity === next.identity,
    )?.grants;
    return (
      !previous ||
      previous.subscribe !== next.grants.subscribe ||
      previous.hidden !== next.grants.hidden ||
      previous.publish.length !== next.grants.publish.length ||
      next.grants.publish.some((source) => !previous.publish.includes(source))
    );
  });
}
