import { turnTakingSettings } from '@daisy/ai-voice';
import { assertNever } from '@daisy/protocol/assert-never';

/** What a turn answers. */
export type Owed =
  /** The speech itself, or the asking seat's first question. */
  | { readonly kind: 'opening' }
  /**
   * One peer turn, named by the server instant that peer last spoke. A
   * `brief` one may be a one-word reply or only a sound: it is answered only
   * once its words are in the transcript.
   */
  | {
      readonly kind: 'peer-turn';
      readonly peer: string;
      readonly spokeUntilMs: number;
      readonly brief: boolean;
      /**
       * When this brief sound closes a run of them (a cough, then "yes"),
       * the instant the first one's peer last spoke: the words of any of
       * them answer for the run.
       */
      readonly sinceMs?: number;
    }
  /**
   * The asking seat's own question, which met silence. `again` once the
   * pressed question met silence too: the seat asks a different one.
   */
  | { readonly kind: 'unanswered'; readonly again: boolean };

/**
 * What a bot seat owes right now. One value: a seat cannot owe a turn and be
 * finished, or be speaking with nothing owed.
 */
export type Duty =
  /**
   * Nothing is owed until a peer's turn ends. `onSilence` is what the asking
   * seat does if its last question meets no peer speech: press it, then move
   * on to another, once each. `yielded` is a turn the bot stood down from
   * for a peer's speech, having bought nothing: owed again, at that cost, if
   * the peer said nothing more.
   */
  | {
      readonly status: 'waiting';
      readonly onSilence: 'press' | 'move-on' | null;
      readonly yielded: Turn | null;
    }
  /**
   * A turn is owed. `paused` after a refusal or a failure: it starts only
   * once the pause is over. A turn that replaces it starts with no pause.
   */
  | ({ readonly status: 'owed'; readonly paused: boolean } & Turn)
  /**
   * The turn is being prepared or said. `hushedBy` is the peer talking over
   * the bot's audio: the phrase in play went quiet for them (unless it had
   * already given way twice), and the turn keeps what it bought and waits
   * for that peer's turn to end. `hushes` counts the talk-overs that proved
   * brief since a phrase was last said. `interjection` is such a talk-over
   * whose words are not known yet: nothing more is said until they are.
   */
  | ({
      readonly status: 'speaking';
      readonly hushedBy: string | null;
      readonly hushes: number;
      readonly interjection: Interjection | null;
    } & Turn)
  /** Nothing more is ever said under this claim. */
  | { readonly status: 'over' };

/** A brief talk-over, named by the server instant its peer last spoke. */
export type Interjection = {
  readonly peer: string;
  readonly spokeUntilMs: number;
};

/** One owed turn and what it has cost so far. */
type Turn = {
  readonly to: Owed;
  /** Attempts spent on failures. */
  readonly attempts: number;
  /** Refusals and failures in a row with nothing said between: each lengthens the pause. */
  readonly setbacks: number;
};

/** After a setback the turn waits this long... */
const RETRY_FIRST_MS = 200;
/** ...doubling with each one in a row, up to the control pulse's own pace. */
const RETRY_MAX_MS = 3000;
/** How long a paused turn waits before it may start again. */
export const retryPauseMs = (duty: Duty): number =>
  duty.status === 'owed' && duty.paused
    ? Math.min(RETRY_FIRST_MS * 2 ** (duty.setbacks - 1), RETRY_MAX_MS)
    : 0;

export type SpeakerState = {
  readonly duty: Duty;
  /** Completed peer turns remain answered after the current duty is dropped. */
  readonly answeredThroughMs: number | null;
  /**
   * What the asking seat still does when a question of its meets silence,
   * since it last put one to the peer's own words: press it, then move on
   * to another, once each. A sound with no words, or words that asked
   * nothing, restarts the silence and never the count.
   */
  readonly intoSilence: 'press' | 'move-on' | null;
  /** The peers between their speech starting and their turn ending. */
  readonly midTurn: readonly string[];
};

export type DutyRules = {
  readonly crossEx: boolean;
  /** This seat is the segment's scheduled one: a speech's speaker, or cross-examination's asker. */
  readonly asks: boolean;
  readonly maxAttempts: number;
};

export type DutyEvent =
  | { readonly type: 'woke' }
  /** The pause after a setback is over. */
  | { readonly type: 'pause-ended' }
  /** A phrase was said: the turn is moving again. */
  | { readonly type: 'phrase-said' }
  /** A peer began speaking, or talked over the bot; `audible` is the bot's own audio. */
  | {
      readonly type: 'peer-spoke';
      readonly peer: string;
      readonly audible: boolean;
      /** Whether the running turn has bought anything yet. */
      readonly bought: boolean;
    }
  /**
   * A peer mid-turn has spoken for longer than an interjection: they hold
   * the floor. `audible` is the bot's own audio.
   */
  | {
      readonly type: 'peer-spoke-on';
      readonly peer: string;
      readonly audible: boolean;
    }
  | {
      readonly type: 'peer-turn-ended';
      readonly peer: string;
      readonly spokeUntilMs: number;
      /** How long that peer's speech in the turn lasted. */
      readonly spokeForMs: number;
    }
  /**
   * What capture made of the interjection that ended at `spokeUntilMs`:
   * `worded` once its line is in the transcript; not, once capture heard it
   * through and wrote none, or the wait for it ran out.
   */
  | {
      readonly type: 'interjection-heard';
      readonly spokeUntilMs: number;
      readonly worded: boolean;
    }
  /** The asking seat's question has met silence for long enough. */
  | { readonly type: 'silence-elapsed' }
  | { readonly type: 'delivered' }
  /**
   * The peer turn being answered called for no reply: only a sound, with no
   * words in the transcript, or words that asked nothing of this seat.
   */
  | { readonly type: 'passed' }
  /** A refusal that can clear; `authorityChanged` when what was prepared no longer fits. */
  | { readonly type: 'deferred'; readonly authorityChanged: boolean }
  /** An attempt was spent; `unusable` when the answer bought cannot be said. */
  | { readonly type: 'failed'; readonly unusable: boolean }
  | { readonly type: 'refused-for-good' }
  | { readonly type: 'stopped' };

/** What the speaker must do for a transition, in order. */
export type DutyEffect =
  /** Begin the turn now owed. */
  | 'start'
  /**
   * Silence the phrase in play at once. The turn keeps what it bought and
   * goes on from that phrase once the floor is free.
   */
  | 'hush'
  /** Stop the running turn: a newer one is owed, or the claim is ending. */
  | 'restart'
  /** Forget what was prepared or bought for the turn. */
  | 'drop'
  /** Clear audio still queued from a turn already delivered. */
  | 'silence'
  /** Wake again after `retryPauseMs`, without waiting for the next pulse. */
  | 'retry-soon'
  /** Start counting the silence after the asking seat's question. */
  | 'await-reply';

type Step = {
  readonly state: SpeakerState;
  readonly effects: readonly DutyEffect[];
};

/**
 * Only the seat a segment is scheduled to opens it (INTX-17): a speech's own
 * speaker, or cross-examination's asker. Every other bot waits, so it never
 * speaks over a speech it does not hold.
 */
export const initialSpeakerState = (rules: DutyRules): SpeakerState => ({
  duty: rules.asks ? owe({ kind: 'opening' }) : WAITING,
  midTurn: [],
  answeredThroughMs: null,
  intoSilence: null,
});

const WAITING: Duty = { status: 'waiting', onSilence: null, yielded: null };
const yieldedTo = (yielded: Turn): Duty => ({ ...WAITING, yielded });
/**
 * Speech shorter than this may not be a turn at all: a cough, a click, a
 * breath, or a one-word answer ("yes", "no"), which runs 300 to 500 ms as
 * heard. The hearing cannot tell them apart, so such a turn is owed an
 * answer only once capture has put its words in the transcript.
 */
const BRIEF_TURN_MS = 400;
/**
 * Sound over the bot shorter than this is an interjection ("thank you",
 * "yes", "mm-hm", a cough): the bot goes quiet for it, and what it does next
 * waits on the words. With words it was that peer's turn, however short;
 * with none, the answer goes on. Longer, and the peer has taken the floor.
 * It is the length the hearing itself calls brief and ends after its
 * shorter pause.
 */
const INTERJECTION_MS = turnTakingSettings.briefSpeechMs;
/**
 * After this many interjections in a row over one phrase, a further sound
 * no longer hushes it at once: an echo or a noisy room must not stop every
 * sentence. Speech that goes on past an interjection's length still does.
 */
const MAX_HUSHES = 2;
/** A turn newly owed: nothing spent, nothing to wait for. */
const owe = (to: Owed): Duty => ({
  status: 'owed',
  to,
  attempts: 0,
  setbacks: 0,
  paused: false,
});
/** The cost of a turn, without its status. */
const costOf = ({ to, attempts, setbacks }: Turn): Turn => ({
  to,
  attempts,
  setbacks,
});

/** A peer speaking over audible bot audio hushes it; nothing bought is thrown away. */
function peerSpoke(
  state: SpeakerState,
  event: Extract<DutyEvent, { type: 'peer-spoke' }>,
  rules: DutyRules,
): Step {
  if (!rules.crossEx) return { state, effects: [] };
  const midTurn = state.midTurn.includes(event.peer)
    ? state.midTurn
    : [...state.midTurn, event.peer];
  const { duty } = state;
  switch (duty.status) {
    case 'speaking':
      if (event.audible)
        // Talked over: the phrase in play goes quiet and the turn waits for
        // that peer's turn to end, unless it has already given way twice
        // for sounds that came to nothing. Then only speech that goes on
        // hushes it (`peerSpokeOn`).
        return {
          state: {
            ...state,
            duty: { ...duty, hushedBy: duty.hushedBy ?? event.peer },
            midTurn,
          },
          effects: duty.hushes >= MAX_HUSHES ? [] : ['hush'],
        };
      // The peer has more to say and nothing was bought for what they said
      // so far: the turn stands down, and their turn ending owes the answer.
      // A turn that has bought its answer keeps it and holds its audio.
      return event.bought
        ? { state: { ...state, duty, midTurn }, effects: [] }
        : {
            state: { ...state, duty: yieldedTo(costOf(duty)), midTurn },
            effects: ['restart'],
          };
    case 'waiting':
      // The peer replied (or made a sound at all): nothing is pressed while
      // they speak.
      return {
        state: {
          ...state,
          duty: duty.yielded ? yieldedTo(duty.yielded) : WAITING,
          midTurn,
        },
        effects: event.audible ? ['silence'] : [],
      };
    case 'owed':
    case 'over':
      return {
        state: { ...state, duty, midTurn },
        effects: event.audible ? ['silence'] : [],
      };
    default:
      return assertNever(duty);
  }
}

/** Speech that has gone on past an interjection's length hushes a phrase a brief sound could not. */
function peerSpokeOn(
  state: SpeakerState,
  event: Extract<DutyEvent, { type: 'peer-spoke-on' }>,
  rules: DutyRules,
): Step {
  const { duty } = state;
  if (
    !rules.crossEx ||
    duty.status !== 'speaking' ||
    !event.audible ||
    // Already quiet for a talk-over: only one it talked through is left.
    (duty.hushedBy !== null && duty.hushes < MAX_HUSHES)
  )
    return { state, effects: [] };
  return {
    state: { ...state, duty: { ...duty, hushedBy: event.peer } },
    effects: ['hush'],
  };
}

/** Each ended peer turn is owed one answer; a newer one replaces an older. */
function peerTurnEnded(
  state: SpeakerState,
  event: Extract<DutyEvent, { type: 'peer-turn-ended' }>,
  rules: DutyRules,
): Step {
  if (!rules.crossEx) return { state, effects: [] };
  if (
    state.answeredThroughMs !== null &&
    event.spokeUntilMs <= state.answeredThroughMs
  )
    return { state, effects: [] };
  const midTurn = state.midTurn.filter((peer) => peer !== event.peer);
  if (state.duty.status === 'over')
    return { state: { ...state, midTurn }, effects: [] };
  // An interjection whose words are already awaited, reported again.
  if (
    state.duty.status === 'speaking' &&
    state.duty.interjection?.peer === event.peer &&
    event.spokeUntilMs <= state.duty.interjection.spokeUntilMs
  )
    return { state: { ...state, midTurn }, effects: [] };
  // The turn of the peer who talked over the bot is over, whatever it was.
  const hushed =
    state.duty.status === 'speaking' && state.duty.hushedBy === event.peer;
  const duty: Duty =
    state.duty.status === 'speaking' && hushed
      ? { ...state.duty, hushedBy: null }
      : state.duty;
  // An interjection: what the turn does next waits on its words
  // (`interjectionHeard`). So does a further brief sound from that peer
  // while they are awaited: it is the same interjection, going on.
  if (
    duty.status === 'speaking' &&
    (hushed || duty.interjection?.peer === event.peer) &&
    event.spokeForMs < INTERJECTION_MS
  )
    return {
      state: {
        ...state,
        duty: {
          ...duty,
          hushes: hushed ? duty.hushes + 1 : duty.hushes,
          interjection: { peer: event.peer, spokeUntilMs: event.spokeUntilMs },
        },
        midTurn,
      },
      effects: [],
    };
  if (event.spokeForMs < BRIEF_TURN_MS) {
    // A brief sound still unheard, owed or stood down from, and now another:
    // the run is owed as one, and the words of any of them answer for it.
    const unheard =
      duty.status === 'owed'
        ? duty
        : duty.status === 'waiting'
          ? duty.yielded
          : null;
    if (
      unheard?.to.kind === 'peer-turn' &&
      unheard.to.brief &&
      unheard.to.peer === event.peer &&
      unheard.to.spokeUntilMs < event.spokeUntilMs
    )
      return {
        state: {
          ...state,
          duty: {
            status: 'owed',
            ...costOf(unheard),
            to: {
              ...briefTurn(event),
              sinceMs: unheard.to.sinceMs ?? unheard.to.spokeUntilMs,
            },
            paused: duty.status === 'owed' && duty.paused,
          },
          midTurn,
        },
        effects: [],
      };
    // A turn owed or under way is left alone: the peer is no longer
    // mid-turn, and nothing is owed for the sound or dropped because of it.
    if (duty.status !== 'waiting')
      return { state: { ...state, duty, midTurn }, effects: [] };
    // The turn it stood down from is owed again, at what it had already
    // cost: the peer added nothing.
    if (duty.yielded)
      return {
        state: {
          ...state,
          duty: { status: 'owed', ...duty.yielded, paused: false },
          midTurn,
        },
        effects: [],
      };
    // A one-word reply, or only a sound: owed, and answered only if its
    // words reach the transcript.
    return {
      state: { ...state, duty: owe(briefTurn(event)), midTurn },
      effects: ['drop'],
    };
  }
  // Turns end in the order they are heard to, not the order they were spoken:
  // an unheard peer's turn ends late. The turn spoken last is the one owed.
  if (
    (duty.status === 'owed' || duty.status === 'speaking') &&
    duty.to.kind === 'peer-turn' &&
    duty.to.spokeUntilMs >= event.spokeUntilMs
  )
    return { state: { ...state, duty, midTurn }, effects: [] };
  // Under a turn's worth of speech while the bot's own turn is under way,
  // though it silenced nothing (a sound in the beat between two phrases):
  // an interjection all the same, and its words decide.
  if (duty.status === 'speaking' && event.spokeForMs < INTERJECTION_MS)
    return {
      state: {
        ...state,
        duty: {
          ...duty,
          interjection: { peer: event.peer, spokeUntilMs: event.spokeUntilMs },
        },
        midTurn,
      },
      effects: [],
    };
  return {
    state: {
      ...state,
      duty: owe({ ...briefTurn(event), brief: false }),
      midTurn,
    },
    effects: duty.status === 'speaking' ? ['restart'] : ['drop'],
  };
}
const briefTurn = (
  event: Extract<DutyEvent, { type: 'peer-turn-ended' }>,
): Extract<Owed, { kind: 'peer-turn' }> => ({
  kind: 'peer-turn',
  peer: event.peer,
  spokeUntilMs: event.spokeUntilMs,
  brief: true,
});

/**
 * An interjection's words decide what the turn it interrupted does. With
 * words it was that peer's turn, however short: a reply to it is owed, and
 * replaces the interrupted answer. With none the answer goes on, and the
 * sound is never waited for again.
 */
function interjectionHeard(
  state: SpeakerState,
  event: Extract<DutyEvent, { type: 'interjection-heard' }>,
): Step {
  const { duty } = state;
  if (
    duty.status !== 'speaking' ||
    duty.interjection === null ||
    event.spokeUntilMs > duty.interjection.spokeUntilMs
  )
    return { state, effects: [] };
  if (event.worded)
    return {
      state: {
        ...state,
        duty: owe({
          kind: 'peer-turn',
          peer: duty.interjection.peer,
          spokeUntilMs: event.spokeUntilMs,
          brief: true,
        }),
      },
      effects: ['restart'],
    };
  // A later sound from that peer is still to be heard.
  if (event.spokeUntilMs < duty.interjection.spokeUntilMs)
    return { state, effects: [] };
  return {
    state: {
      ...state,
      duty: { ...duty, interjection: null },
      answeredThroughMs: Math.max(
        state.answeredThroughMs ?? event.spokeUntilMs,
        event.spokeUntilMs,
      ),
    },
    effects: [],
  };
}

/** The asking seat waits on its question; anyone else just waits. */
const awaitingReply = (
  rules: DutyRules,
  onSilence: 'press' | 'move-on' | null,
): { readonly duty: Duty; readonly effects: readonly DutyEffect[] } => {
  const counted = rules.asks ? onSilence : null;
  return {
    duty: { status: 'waiting', onSilence: counted, yielded: null },
    effects: counted ? ['drop', 'await-reply'] : ['drop'],
  };
};

/**
 * What the asking seat does if the turn it just said meets silence. A
 * question that meets silence is pressed, then left for another, once each:
 * after that nobody is there to ask.
 */
const intoSilenceAfter = (to: Owed): SpeakerState['intoSilence'] =>
  to.kind !== 'unanswered' ? 'press' : to.again ? null : 'move-on';

/** The duty after its running turn ended some way. */
function turnEnded(
  duty: Extract<Duty, { status: 'speaking' }>,
  event: Extract<
    DutyEvent,
    {
      type: 'delivered' | 'passed' | 'deferred' | 'failed' | 'refused-for-good';
    }
  >,
  rules: DutyRules,
  intoSilence: SpeakerState['intoSilence'],
): { readonly duty: Duty; readonly effects: readonly DutyEffect[] } {
  // The turn ended while an interjection over it was still unheard: that
  // sound is owed as any brief turn is, answered only if it had words.
  if (
    duty.interjection !== null &&
    (event.type === 'delivered' || event.type === 'passed')
  )
    return {
      duty: owe({ kind: 'peer-turn', ...duty.interjection, brief: true }),
      effects: ['drop'],
    };
  switch (event.type) {
    case 'delivered':
      if (!rules.crossEx)
        return { duty: { status: 'over' }, effects: ['drop'] };
      return awaitingReply(rules, intoSilenceAfter(duty.to));
    case 'passed':
      // Nothing was said to it: the asking seat's question is still
      // unanswered, and its silence is counted afresh from where it stood.
      return awaitingReply(rules, intoSilence);
    case 'deferred':
      return {
        duty: {
          status: 'owed',
          ...costOf(duty),
          setbacks: duty.setbacks + 1,
          paused: true,
        },
        effects:
          // A cross-examination answer belongs to the authority it was made under.
          event.authorityChanged && rules.crossEx
            ? ['drop', 'retry-soon']
            : ['retry-soon'],
      };
    case 'failed': {
      const attempts = duty.attempts + 1;
      if (attempts >= rules.maxAttempts)
        // This turn is spent. A later peer turn is owed afresh; a speech is over.
        return {
          duty: rules.crossEx ? WAITING : { status: 'over' },
          effects: ['drop'],
        };
      return {
        duty: {
          status: 'owed',
          ...costOf(duty),
          attempts,
          setbacks: duty.setbacks + 1,
          paused: true,
        },
        effects: event.unusable ? ['drop', 'retry-soon'] : ['retry-soon'],
      };
    }
    case 'refused-for-good':
      return { duty: { status: 'over' }, effects: ['drop'] };
    default:
      return assertNever(event);
  }
}

/** Whether the turn's end settles a peer turn for good: answered, or passed. */
const settles = (
  duty: Extract<Duty, { status: 'speaking' }>,
  event: DutyEvent,
): duty is Extract<Duty, { status: 'speaking' }> & {
  readonly to: Extract<Owed, { kind: 'peer-turn' }>;
} =>
  duty.to.kind === 'peer-turn' &&
  (event.type === 'delivered' || event.type === 'passed');

/** Pure and total: every event in every state has one answer. */
export function nextSpeakerState(
  state: SpeakerState,
  event: DutyEvent,
  rules: DutyRules,
): Step {
  const { duty, midTurn } = state;
  switch (event.type) {
    case 'woke':
      // A paused turn starts nothing until its pause is over; and in
      // cross-examination nothing starts, or is bought, while a peer is
      // mid-turn: their turn ending may owe a different answer.
      return duty.status === 'owed' &&
        !duty.paused &&
        !(rules.crossEx && midTurn.length > 0)
        ? {
            state: {
              ...state,
              duty: {
                status: 'speaking',
                ...costOf(duty),
                hushedBy: null,
                hushes: 0,
                interjection: null,
              },
              midTurn,
            },
            effects: ['start'],
          }
        : { state, effects: [] };
    case 'pause-ended':
      return duty.status === 'owed' && duty.paused
        ? {
            state: { ...state, duty: { ...duty, paused: false }, midTurn },
            effects: [],
          }
        : { state, effects: [] };
    case 'phrase-said':
      return duty.status === 'speaking' &&
        (duty.setbacks > 0 || duty.hushes > 0)
        ? {
            state: {
              ...state,
              duty: { ...duty, setbacks: 0, hushes: 0 },
              midTurn,
            },
            effects: [],
          }
        : { state, effects: [] };
    case 'peer-spoke':
      return peerSpoke(state, event, rules);
    case 'peer-spoke-on':
      return peerSpokeOn(state, event, rules);
    case 'peer-turn-ended':
      return peerTurnEnded(state, event, rules);
    case 'interjection-heard':
      return interjectionHeard(state, event);
    case 'silence-elapsed':
      return duty.status === 'waiting' &&
        duty.onSilence !== null &&
        midTurn.length === 0
        ? {
            state: {
              ...state,
              duty: owe({
                kind: 'unanswered',
                again: duty.onSilence === 'move-on',
              }),
              midTurn,
            },
            effects: [],
          }
        : { state, effects: [] };
    case 'delivered':
    case 'passed':
    case 'deferred':
    case 'failed':
    case 'refused-for-good': {
      // A turn already replaced has no say over the duty that replaced it;
      // and only a peer's turn can be passed: the seat's own opening and its
      // pressed question are always said.
      if (duty.status !== 'speaking') return { state, effects: [] };
      if (event.type === 'passed' && duty.to.kind !== 'peer-turn')
        return { state, effects: [] };
      const ended = turnEnded(duty, event, rules, state.intoSilence);
      return {
        state: {
          ...state,
          duty: ended.duty,
          midTurn,
          answeredThroughMs: settles(duty, event)
            ? Math.max(
                state.answeredThroughMs ?? duty.to.spokeUntilMs,
                duty.to.spokeUntilMs,
              )
            : state.answeredThroughMs,
          intoSilence:
            event.type === 'delivered' && rules.crossEx
              ? intoSilenceAfter(duty.to)
              : state.intoSilence,
        },
        effects: ended.effects,
      };
    }
    case 'stopped':
      return {
        state: { ...state, duty: { status: 'over' }, midTurn },
        effects: duty.status === 'speaking' ? ['restart', 'drop'] : ['drop'],
      };
    default:
      return assertNever(event);
  }
}
