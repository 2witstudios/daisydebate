import {
  roundControlsAt,
  type RoundCommandOption,
} from '@daisy/debate-engine/position';
import type { InterjectionKind } from '@daisy/protocol/interjection';
import { isNamedSeat, type RoundView } from '@daisy/protocol/round-view';
import { isRoundRunning } from '@daisy/protocol/round';
import { type RoundCommand, type RoundPosition } from '@daisy/protocol/runtime';
import { type RoundCommandEnvelope } from '@daisy/protocol/round-command';
import { instantMs } from '@daisy/clock';
import { formatCountdown } from '../../lib/clock-display';
import {
  interjectionWords,
  speechInSentence,
  startSpeechLabel,
} from '../debate-room/vocabulary';
import { askerLabel, requestWindowAt } from './round-reading';

export type RoundControlIntent = {
  /** Unique among one seat's controls: the type, and the request a grant takes. */
  readonly key: string;
  readonly type: RoundCommandEnvelope['command']['type'];
  /** The command exactly as it posts, with the segment it names (INTX-7). */
  readonly command: RoundCommand;
  readonly label: string;
  /** What the control says once pressed, until its command is answered (FAST-6). */
  readonly pending: string;
  readonly participantId?: string;
  readonly enabled: boolean;
  readonly confirm?: boolean;
  /** One line under the button: what it will do, or why it cannot yet. */
  readonly hint?: string;
  /** How the control stands out: the move that answers an interjection. */
  readonly emphasis?: 'primary' | 'point';
};

/** A control's key: its type, the kind a request asks as, and the request a grant takes (one button each). */
export const controlKeyOf = (command: {
  readonly type?: string | undefined;
  readonly kind?: string | undefined;
  readonly requesterParticipantId?: string | undefined;
}): string =>
  [command.type ?? '', command.kind, command.requesterParticipantId]
    .filter((part) => part !== undefined)
    .join('-');

/** A segment by name inside a sentence ("the affirmative rebuttal"), never its code. */
const speechOf = (view: RoundView, sequence: number) => {
  const segment = view.rules.segments[sequence];
  return segment ? `the ${speechInSentence(segment.label)}` : 'the next speech';
};

/**
 * Why a request cannot be made now (INTJ-14): the floor is held, the
 * protected start still runs (as a countdown), the protected end has begun,
 * or the seat waits out its cooldown (as a countdown).
 */
const requestHint = (
  position: RoundPosition,
  kind: InterjectionKind,
  legal: boolean,
  nowMs: number,
  selfId: string,
): string | undefined => {
  const interjection = position.interjection;
  if (legal || interjection === null) return undefined;
  if (interjection.holder !== null) return 'The floor is being given';
  const cooldown = interjection.cooldowns.find(
    (one) => one.participantId === selfId && one.kind === kind,
  );
  if (cooldown !== undefined)
    return `Again in ${formatCountdown(Math.max(0, instantMs(cooldown.until) - nowMs))}`;
  const window = requestWindowAt(interjection, kind, nowMs);
  if (window?.window === 'protected-start')
    return `Opens in ${formatCountdown(window.opensInMs)}`;
  return window?.window === 'protected-end'
    ? 'Closed for the rest of this speech'
    : undefined;
};

/** The kind of the request this seat stands with, for its withdraw button. */
const ownRequestKind = (
  position: RoundPosition,
  selfId: string,
): InterjectionKind => {
  const interjection = position.interjection;
  return (
    interjection?.requests.find((one) => one.participantId === selfId)?.kind ??
    interjection?.queue.find((one) => one.participantId === selfId)?.kind ??
    'poi'
  );
};

/** The kind of one standing request, by its seat. */
const standingKind = (
  position: RoundPosition,
  requesterId: string,
): InterjectionKind =>
  position.interjection?.requests.find(
    (one) => one.participantId === requesterId,
  )?.kind ?? 'poi';

/**
 * The kind a granter's Decline answers: that of the first standing request
 * the engine lets this seat grant, never one another granter answers.
 */
const answeredKindOf = (
  options: readonly RoundCommandOption[],
  position: RoundPosition,
): InterjectionKind => {
  const grant = options.find(({ command }) => command.type === 'grant_floor');
  return grant?.command.type === 'grant_floor'
    ? standingKind(position, grant.command.requesterParticipantId)
    : 'poi';
};

/** The words on each command; what is offered and legal is the engine's. */
const wording = (
  view: RoundView,
  option: RoundCommandOption,
  position: RoundPosition,
  nowMs: number,
  selfId: string,
  /** The kind this seat's Decline answers. */
  declineKind: InterjectionKind,
): Pick<RoundControlIntent, 'label' | 'confirm' | 'hint' | 'emphasis'> => {
  const { command, legal } = option;
  switch (command.type) {
    case 'start_prep': {
      const before = speechOf(view, command.sequence);
      if (!legal)
        return {
          label: position.prepExpired ? 'Prep has ended' : 'Prep spent',
          hint: `No prep before ${before}`,
        };
      return position.openSegment
        ? {
            label: 'Call prep',
            hint: `Starts the moment ${speechOf(view, position.openSegment.sequence)} ends`,
          }
        : { label: 'Take prep time', hint: `Before ${before}` };
    }
    case 'cancel_prep':
      return {
        label: 'Cancel prep',
        hint: `Prep is called before ${speechOf(view, command.sequence)}`,
      };
    case 'start_speech': {
      const segment = view.rules.segments[command.sequence];
      return {
        label: segment ? startSpeechLabel(segment.label) : 'Start speech',
        hint: 'Ends prep; unused prep stays your side’s',
        emphasis: 'primary',
      };
    }
    case 'yield':
      return position.openSegment?.type === 'cross_ex'
        ? {
            label: 'End cross-examination',
            confirm: true,
            hint: 'Unused time is not added to prep',
          }
        : { label: 'End speech', confirm: true };
    case 'request_floor': {
      const hint = requestHint(position, command.kind, legal, nowMs, selfId);
      return {
        label: interjectionWords[command.kind].request,
        emphasis: 'point',
        ...(hint === undefined ? {} : { hint }),
      };
    }
    case 'withdraw_request':
      return {
        label: interjectionWords[ownRequestKind(position, selfId)].withdraw,
      };
    case 'grant_floor': {
      const words =
        interjectionWords[
          standingKind(position, command.requesterParticipantId)
        ];
      const request = position.interjection?.requests.find(
        (one) => one.participantId === command.requesterParticipantId,
      );
      return {
        label: words.grant(
          askerLabel(view, position, command.requesterParticipantId),
        ),
        emphasis: 'point',
        // The lapse, counted down for the one who answers (INTJ-14).
        ...(request?.lapsesAt === null || request === undefined
          ? {}
          : {
              hint: `Lapses in ${formatCountdown(Math.max(0, instantMs(request.lapsesAt) - nowMs))}`,
            }),
      };
    }
    case 'decline_requests':
      return { label: interjectionWords[declineKind].decline };
    case 'end_interjection': {
      // The holder gives the floor back; its owner or granter takes it back.
      const holder = position.interjection?.holder;
      const words = interjectionWords[holder?.kind ?? 'poi'];
      return {
        label: holder?.participantId === selfId ? words.done : words.resume,
        emphasis: 'primary',
        ...(holder === undefined || holder === null
          ? {}
          : {
              hint: `Ends by itself in ${formatCountdown(holder.remainingMs)}`,
            }),
      };
    }
    case 'forfeit':
      return { label: 'Forfeit round', confirm: true };
    case 'leave':
      return { label: 'Leave round', confirm: true };
  }
};

/** What each command is doing while it is on its way, in the control's own words. */
const pendingWording = (
  command: RoundCommandOption['command'],
  position: RoundPosition,
  selfId: string,
  declineKind: InterjectionKind,
): string => {
  switch (command.type) {
    case 'start_prep':
      return 'Calling prep…';
    case 'cancel_prep':
      return 'Cancelling prep…';
    case 'start_speech':
      return 'Starting speech…';
    case 'yield':
      return position.openSegment?.type === 'cross_ex'
        ? 'Ending cross-examination…'
        : 'Ending speech…';
    case 'request_floor':
      return interjectionWords[command.kind].pending.request;
    case 'withdraw_request':
      return interjectionWords[ownRequestKind(position, selfId)].pending
        .withdraw;
    case 'grant_floor':
      return interjectionWords[
        standingKind(position, command.requesterParticipantId)
      ].pending.grant;
    case 'decline_requests':
      return interjectionWords[declineKind].pending.decline;
    case 'end_interjection': {
      const holder = position.interjection?.holder;
      const words = interjectionWords[holder?.kind ?? 'poi'].pending;
      return holder?.participantId === selfId ? words.done : words.resume;
    }
    case 'forfeit':
      return 'Forfeiting…';
    case 'leave':
      return 'Leaving…';
  }
};

/**
 * What the engine offers this actor's seat now, or null: no such seat, a
 * Round that is over, or a checkpoint this view could not read (no live
 * position, so nothing can be offered). A judge or the moderator is offered
 * only interjections (INTJ-9, INTJ-10).
 */
const seatControls = (view: RoundView, actorId: string, nowMs: number) => {
  const seats = view.participants.filter(isNamedSeat);
  const self = seats.find((p) => p.actorId === actorId && p.kind === 'human');
  if (!self || !isRoundRunning(view.status) || view.checkpoint === null)
    return null;
  return {
    self,
    ...roundControlsAt({
      round: view,
      rules: view.rules,
      segments: view.segments,
      checkpoint: view.checkpoint,
      nowMs,
      participants: seats,
      seat: self,
    }),
  };
};

/**
 * Whether this actor's withdrawal (a forfeit, or leaving a Round no forfeit
 * ends) would be taken now, by the engine's own rule, in the opening or the
 * debate. Leave asks this; it is the one place the question is answered.
 */
export function withdrawalLegalNow(
  view: RoundView,
  actorId: string,
  nowMs: number,
  type: 'forfeit' | 'leave',
): boolean {
  const controls = seatControls(view, actorId, nowMs);
  if (!controls) return false;
  const legal = controls.options.some(
    (option) => option.command.type === type && option.legal,
  );
  // The opening has no segment to persist; the debate posts against one.
  return view.status === 'opening'
    ? legal
    : legal && persistedPhase(view, controls.position);
}

/** The engine's options for this seat in words; a post still meets locked authority and the engine. */
export function roundControlIntents(
  view: RoundView,
  actorId: string,
  nowMs: number,
): readonly RoundControlIntent[] {
  // The opening runs on its own; its only command is the strike on its own form.
  if (view.status === 'opening') return [];
  const controls = seatControls(view, actorId, nowMs);
  if (!controls) return [];
  const { self, position, options } = controls;
  const current = persistedPhase(view, position);
  const declineKind = answeredKindOf(options, position);
  return options.map((option) => ({
    key: controlKeyOf(option.command),
    type: option.command.type,
    command: option.command,
    participantId: self.id,
    enabled: current && option.legal,
    ...wording(view, option, position, nowMs, self.id, declineKind),
    pending: pendingWording(option.command, position, self.id, declineKind),
  }));
}

/**
 * Whether the server has persisted the open segment the Round's clock shows.
 * The clock may display a transition the instant it is due, but a command
 * carries the version this view observed, so acting before the server's tick
 * reaches the view is refused as stale (ISSUE-838).
 */
function persistedPhase(view: RoundView, position: RoundPosition) {
  const persisted = view.segments.find((s) => s.endedAt === null);
  return (
    (persisted?.sequence ?? null) === (position.openSegment?.sequence ?? null)
  );
}
