import { sameSeat } from '@daisy/protocol/seats';
import { interjectionWords } from '../../features/debate-room/vocabulary';
import type { LocalPublication } from '../../features/round-media/model/media-publication';
import type { RoundSnapshot } from './round';
import {
  microphoneOpen,
  microphoneSaid,
  statusLineSaid,
  seatMicrophone,
  type SeatMicrophone,
} from './seat-microphone';

/**
 * One part of what a seat's screen reader is told about the live Round: a
 * key that changes exactly when the part does, and the sentence that says
 * it. A floor held or a request waiting has an `ended` sentence, said
 * before anything else whenever it gives way, so a new stage, the window's
 * words or another's floor never leave the reader believing it still
 * stands. It stays unsaid only when a grant that follows already says it:
 * this seat's own request taken (`unless: 'own-grant'`), or, for the one
 * who answers requests, any grant (`unless: 'any-grant'`).
 */
type Part = {
  readonly key: string;
  readonly text: string | null;
  readonly ended?: {
    readonly said: string;
    readonly unless: 'own-grant' | 'any-grant' | null;
  };
  /** A floor granted: to this seat's own request, or to another's. */
  readonly granted?: 'own' | 'other';
  /** Requests waiting for this seat to answer: a new set of them is no ending. */
  readonly waiting?: true;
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
  if (round.clock?.kind === 'call')
    return 'The round is over. The call stays open until its time is up.';
  if (round.judge === 'human')
    return 'The speeches are over. The judge is writing the ballot.';
  if (round.judge === 'ai')
    return 'The speeches are over. The AI judge is deciding.';
  return 'The speeches are over.';
};

/**
 * Between speeches the clock says what runs: a side's prep by its name,
 * the countdown by the speech it leads to, and nothing while the first
 * speech's length is only shown before the Round starts.
 */
function betweenSpeeches(round: Snapshot, key: string): Part {
  const clock = round.clock;
  if (clock === null) return { key, text: null };
  switch (clock.kind) {
    case 'prep':
      return {
        key: `${key}:prep:${clock.label}`,
        text: `${clock.label} is running.`,
      };
    case 'countdown': {
      const slot = round.speeches[round.liveIndex];
      return {
        key: `${key}:countdown`,
        text: slot ? `${slot.name} is about to start.` : null,
      };
    }
    case 'preview':
    case 'speech':
    case 'judging':
    case 'call':
      return { key: `${key}:${clock.kind}`, text: null };
  }
}

function stageOf(round: Snapshot): Part {
  const slot = round.speeches[round.liveIndex];
  const lead = leadOf(round);
  // A speech is the same stage however its clock reads; prep and the
  // judging window are told apart only by their clock.
  const key = `${round.phase}:${round.liveIndex}`;
  switch (round.phase) {
    case 'judging':
      return {
        key: `${key}:${round.clock?.kind === 'call'}`,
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
      return betweenSpeeches(round, key);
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
      ended: { said: `The ${words.one} is over.`, unless: null },
      granted: role === 'holder' ? 'own' : 'other',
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
      // Withdrawn or lapsed, an answerer is told nobody waits any more.
      ended: {
        said: 'Nobody is waiting for the floor now.',
        unless: 'any-grant',
      },
      waiting: true,
    };
  }
  if (role === 'requesting')
    return {
      key: 'requesting',
      text: `Your ${words.one} is waiting.`,
      ended: { said: `Your ${words.one} was not taken.`, unless: 'own-grant' },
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

type Change = { readonly ended: string | null; readonly text: string | null };

const unchanged: Change = { ended: null, text: null };

const endedSaid = (before: Part, after: Part): string | null => {
  const ended = before.ended;
  if (!ended) return null;
  if (ended.unless === 'own-grant' && after.granted === 'own') return null;
  if (ended.unless === 'any-grant' && after.granted !== undefined) return null;
  // Waiting requests that only grow or shrink have not ended: the new set
  // is said by its own words.
  if (before.waiting && after.waiting) return null;
  return ended.said;
};

const changedPart = (before: Part, after: Part): Change =>
  before.key === after.key
    ? unchanged
    : { ended: endedSaid(before, after), text: after.text };

/**
 * Whether this move changed the seat's microphone to a loss the media
 * status line says, with its cause and Retry (ISSUE-1586). The announcer
 * says nothing of it, and keeps no earlier word about the microphone either
 * ("live" would then be false).
 */
export const microphoneLeftToStatusLine = (
  before: SpokenFloor,
  after: SpokenFloor,
): boolean =>
  before.microphone !== after.microphone &&
  statusLineSaid(before.microphone, after.microphone);

/**
 * The one sentence said as the Round moves from `before` to `after`, or
 * null when nothing this seat hears has changed. An interjection that ended
 * is said first, then the new stage, then what now stands (LAUNCH-12.3). The microphone is
 * named last, when it changes, and when a new stage leaves it open, since
 * that is when a member most needs to know whether they are heard: "live"
 * only once it is publishing, never on the grant alone.
 */
export function spokenChange(
  before: SpokenFloor,
  after: SpokenFloor,
): string | null {
  const stage = changedPart(before.stage, after.stage);
  const interjection = changedPart(before.interjection, after.interjection);
  const called = changedPart(before.called, after.called);
  const stageMoved = before.stage.key !== after.stage.key;
  const mic =
    (before.microphone !== after.microphone &&
      !statusLineSaid(before.microphone, after.microphone)) ||
    (stageMoved && stage.text !== null && microphoneOpen(after.microphone))
      ? microphoneSaid[after.microphone]
      : null;
  // Only an interjection ends with words: a stage or called prep gives way
  // to the next, which says itself.
  const said = [
    interjection.ended,
    stage.text,
    interjection.text,
    called.text,
    mic,
  ].filter((sentence) => sentence !== null);
  return said.length > 0 ? said.join(' ') : null;
}
