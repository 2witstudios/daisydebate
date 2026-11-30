import { sameSeat } from '@daisy/protocol/seats';
import { interjectionWords } from '../../features/debate-room/vocabulary';
import type { LocalPublication } from '../../features/round-media/model/media-publication';
import type { RoundSnapshot } from './round';
import {
  microphoneOpen,
  microphoneSaid,
  seatMicrophone,
  type SeatMicrophone,
} from './seat-microphone';

/**
 * One part of what a seat's screen reader is told about the live Round: a
 * key that changes exactly when the part does, and the sentence that says
 * it. A floor held or a request waiting has an `ended` sentence, said first
 * whenever it gives way, so the window's words or another's floor never
 * leave the reader believing it still stands. The one exception is this
 * seat's own request being taken (`takesOwnRequest`), which its own words
 * already say.
 */
type Part = {
  readonly key: string;
  readonly text: string | null;
  readonly ended?: string;
  readonly takesOwnRequest?: true;
};

/**
 * The spoken floor: the Round as this seat hears it move (LAUNCH-12.2,
 * LAUNCH-12.3). The stage and who holds the floor, this seat's microphone,
 * an interjection, and prep a side called. Each part is said once when it
 * changes, politely, and the page never moves focus for it: a debater may be
 * typing or pressing a control mid-speech.
 */
export type SpokenFloor = {
  readonly stage: Part;
  /** As the controls show it: the grant, then the device's evidence. */
  readonly microphone: SeatMicrophone;
  readonly interjection: Part;
  readonly called: Part;
};

type Snapshot = Pick<
  RoundSnapshot,
  | 'phase'
  | 'speeches'
  | 'liveIndex'
  | 'self'
  | 'others'
  | 'clock'
  | 'judge'
  | 'micLive'
  | 'interjection'
  | 'prepCalled'
>;

const silent: Part = { key: 'none', text: null };

/** Who is scheduled to lead the live segment, as this seat names them. */
const leadOf = (round: Snapshot) => {
  const lead = round.speeches[round.liveIndex]?.lead ?? null;
  if (lead === null) return null;
  if (sameSeat(lead, round.self.seat)) return 'you' as const;
  const other = round.others.find((debater) => sameSeat(debater.seat, lead));
  return other ? `${other.name}, ${other.sideLabel},` : null;
};

const judgingText = (round: Snapshot) => {
  if (round.clock?.label === 'Call ends')
    return 'The round is over. The call stays open until its time is up.';
  if (round.judge === 'human')
    return 'The speeches are over. The judge is writing the ballot.';
  if (round.judge === 'ai')
    return 'The speeches are over. The AI judge is deciding.';
  return 'The speeches are over.';
};

function stageOf(round: Snapshot): Part {
  const slot = round.speeches[round.liveIndex];
  const lead = leadOf(round);
  // A speech is the same stage however its clock reads; prep and the
  // judging window are told apart only by their clock.
  const key = `${round.phase}:${round.liveIndex}`;
  switch (round.phase) {
    case 'judging':
      return {
        key: `${key}:${round.clock?.label === 'Call ends'}`,
        text: judgingText(round),
      };
    case 'own-speech':
      return { key, text: `Your speech: ${slot?.name ?? 'speech'}.` };
    case 'opponent-speaking':
      return {
        key,
        text: slot
          ? lead && lead !== 'you'
            ? `${slot.name}: ${lead} has the floor.`
            : `${slot.name}.`
          : null,
      };
    case 'cross-ex':
      return {
        key,
        text: slot
          ? lead === 'you'
            ? `${slot.name}: you ask the questions.`
            : lead
              ? `${slot.name}: ${lead} asks the questions.`
              : `${slot.name}.`
          : null,
      };
    case 'prep':
    case 'waiting':
      return round.clock
        ? {
            key: `${key}:${round.clock.label}`,
            text: `${round.clock.label} is running.`,
          }
        : { key, text: null };
  }
}

function interjectionOf(round: Snapshot): Part {
  const interjection = round.interjection;
  if (interjection === null) return silent;
  const { holder, requests, role, window, kind } = interjection;
  if (holder) {
    const words = interjectionWords[holder.kind];
    return {
      key: `holder:${holder.participantId}`,
      text:
        role === 'holder'
          ? `You have the floor for your ${words.one}.`
          : `${holder.name} has the ${words.one}.`,
      ended: `The ${words.one} is over.`,
      ...(role === 'holder' ? { takesOwnRequest: true as const } : {}),
    };
  }
  const words = interjectionWords[kind];
  const answerable = requests.filter((request) => request.kind === kind);
  if (answerable.length > 0 && (role === 'owner' || role === 'granter')) {
    const [first] = answerable;
    return {
      key: `asked:${answerable.map((request) => request.participantId).join(',')}`,
      text:
        answerable.length === 1 && first
          ? `${words.asks(first.name)}.`
          : `${answerable.length} waiting: ${words.name.toLowerCase()}.`,
    };
  }
  if (role === 'requesting')
    return {
      key: 'requesting',
      text: `Your ${words.one} is waiting.`,
      ended: `Your ${words.one} was not taken.`,
    };
  if (window === 'open')
    return { key: 'window:open', text: `${words.name} are open.` };
  if (window === 'protected-end')
    return {
      key: 'window:closed',
      text: `${words.name} are closed for the rest of this speech.`,
    };
  return silent;
}

function calledOf(round: Snapshot): Part {
  const called = round.prepCalled;
  if (called === null) return silent;
  return {
    key: `${called.side}:${called.before}`,
    text: `${called.own ? 'Your side’s prep is called' : `${called.side} called prep`}. It starts the moment the ${called.after} ends.`,
  };
}

/** What this seat's screen reader is told about the Round now. */
export const spokenFloor = (
  round: Snapshot,
  publication: LocalPublication = null,
): SpokenFloor => ({
  stage: stageOf(round),
  microphone: seatMicrophone(round.micLive, publication),
  interjection: interjectionOf(round),
  called: calledOf(round),
});

/** Changes exactly when something would be said. */
export const spokenFloorKey = (floor: SpokenFloor): string =>
  [
    floor.stage.key,
    floor.microphone,
    floor.interjection.key,
    floor.called.key,
  ].join('|');

const changedPart = (before: Part, after: Part): string | null => {
  if (before.key === after.key) return null;
  // What stood is said to be over first, unless what follows is this seat's
  // own request taken (LAUNCH-12.3).
  const ended = after.takesOwnRequest ? undefined : before.ended;
  const said = [ended, after.text].filter((sentence) => sentence != null);
  return said.length > 0 ? said.join(' ') : null;
};

/**
 * The one sentence said as the Round moves from `before` to `after`, or
 * null when nothing this seat hears has changed. The microphone is named
 * when it changes, and when a new stage leaves it open, since that is when
 * a member most needs to know whether they are heard: "live" only once it
 * is publishing, never on the grant alone.
 */
export function spokenChange(
  before: SpokenFloor,
  after: SpokenFloor,
): string | null {
  const stage = changedPart(before.stage, after.stage);
  const mic =
    before.microphone !== after.microphone ||
    (stage !== null && microphoneOpen(after.microphone))
      ? microphoneSaid[after.microphone]
      : null;
  const said = [
    stage,
    changedPart(before.interjection, after.interjection),
    changedPart(before.called, after.called),
    mic,
  ].filter((sentence) => sentence !== null);
  return said.length > 0 ? said.join(' ') : null;
}
