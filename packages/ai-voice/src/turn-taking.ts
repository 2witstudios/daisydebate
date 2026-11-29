/**
 * Cross-examination turn-taking from the levels of a peer's microphone as
 * the server hears it: a pure state machine fed one sample per audio frame.
 * It reports when the peer starts speaking, when their turn ends (a pause
 * long enough after speech, shorter after a brief sound) and when they talk
 * over the bot.
 *
 * Speech is not a steady level: it dips between syllables. A level counts as
 * held through a dip shorter than `dipMs`, so a dip inside a word neither
 * ends a barge-in nor starts a pause, while a single click, which nothing
 * follows, is over before it can count as speech.
 *
 * A sample may be unheard (`level: null`): no fresh audio arrived. That is
 * neither speech nor silence. It never starts speech or a barge-in, and it
 * keeps a turn in progress; a peer unheard for the whole end-of-turn pause
 * has ended their turn as far as anyone can hear.
 */
export type TurnTakingSettings = {
  /** The length of one frame: the instants fed are frame ends. */
  readonly frameMs: number;
  /** Frame level (RMS, 0..1) that counts as speech. */
  readonly speechLevel: number;
  /** Speech must last this long before it counts. */
  readonly minSpeechMs: number;
  /** A pause this long after speech ends the peer's turn. */
  readonly endOfTurnMs: number;
  /** While the bot plays, the level that counts as talking over it. */
  readonly bargeLevel: number;
  /** ...held for this long. */
  readonly bargeMs: number;
  /** A dip below a level shorter than this does not break it. */
  readonly dipMs: number;
  /**
   * A turn with less speech than this, first frame to last, is brief: a
   * cough, an interjection, a one-word reply.
   */
  readonly briefSpeechMs: number;
  /**
   * A brief turn ends after this shorter pause. Whoever it interrupted, or
   * whoever asked the question it answers, is not kept waiting out the pause
   * a speaker gathering a sentence needs.
   */
  readonly briefEndOfTurnMs: number;
};

/**
 * For the echo-cancelled track the server subscribes to. The barge-in level
 * sits above the speech level because a trace of the bot's own voice can
 * come back through the peer's microphone.
 */
export const turnTakingSettings: TurnTakingSettings = {
  frameMs: 10,
  speechLevel: 0.015,
  minSpeechMs: 150,
  endOfTurnMs: 900,
  bargeLevel: 0.035,
  bargeMs: 200,
  dipMs: 80,
  briefSpeechMs: 700,
  briefEndOfTurnMs: 500,
};

export type TurnTakingEvent =
  | { readonly kind: 'speech-start' }
  | { readonly kind: 'barge-in' }
  /**
   * The turn's speech has passed the brief bound: it is no interjection,
   * and the peer holds the floor. Once per turn.
   */
  | { readonly kind: 'sustained' }
  /**
   * `spokeFrom` and `spokeUntil` are the instants of the first and the last
   * frame counted as the peer's own speech in the turn; `spokeForMs` is how
   * long that speech lasted, the first frame's own length included, and
   * `silentForMs` how long ago they last spoke when the turn ended.
   */
  | {
      readonly kind: 'end-of-turn';
      readonly spokeFrom: number;
      readonly spokeUntil: number;
      readonly spokeForMs: number;
      readonly silentForMs: number;
    };

export function createTurnTaking(settings: TurnTakingSettings) {
  let speaking = false;
  /** The last frames at each level; a level holds for `dipMs` past them. */
  let speechAt = -Infinity;
  let bargeAt = -Infinity;
  /** The last frame heard, at any level. */
  let heardAt = -Infinity;
  let aboveSince: number | null = null;
  let quietSince: number | null = null;
  let bargeSince: number | null = null;
  /** One barge-in per stretch of talking over: armed again once it stops. */
  let barged = false;
  /** Whether this turn was already reported as past the brief bound. */
  let sustained = false;
  let spokeFrom = 0;
  let spokeUntil = 0;
  /** How long the turn's speech has lasted so far, first frame to last. */
  const spokeForMs = () => spokeUntil - spokeFrom + settings.frameMs;
  const endTurn = (at: number): TurnTakingEvent => {
    speaking = false;
    sustained = false;
    aboveSince = null;
    quietSince = null;
    return {
      kind: 'end-of-turn',
      spokeFrom,
      spokeUntil,
      spokeForMs: spokeForMs(),
      silentForMs: at - spokeUntil,
    };
  };
  /**
   * Time without speech counts toward the end of a turn in progress: the
   * full pause after a turn's worth of speech, the shorter one after a brief
   * sound.
   */
  const pause = (at: number): TurnTakingEvent | null => {
    if (!speaking) return null;
    quietSince ??= at;
    const needed =
      spokeForMs() < settings.briefSpeechMs
        ? settings.briefEndOfTurnMs
        : settings.endOfTurnMs;
    return at - quietSince >= needed ? endTurn(at) : null;
  };
  const unheard = (at: number): TurnTakingEvent | null => {
    speechAt = -Infinity;
    bargeAt = -Infinity;
    aboveSince = null;
    bargeSince = null;
    barged = false;
    return pause(at);
  };
  /** While the bot plays: only a voice above its own echo, sustained, counts. */
  const whilePlaying = (at: number): TurnTakingEvent | null => {
    aboveSince = null;
    if (at - bargeAt > settings.dipMs) {
      bargeSince = null;
      barged = false;
      // Below speech level is quiet for certain; between the two levels may
      // be the bot's echo, which neither continues nor ends a turn.
      return at - speechAt > settings.dipMs ? pause(at) : null;
    }
    quietSince = null;
    bargeSince ??= at;
    if (barged || at - bargeSince < settings.bargeMs) return null;
    barged = true;
    // A peer already mid-turn is still talking over the bot.
    if (!speaking) spokeFrom = bargeSince;
    speaking = true;
    return { kind: 'barge-in' };
  };
  const whileListening = (at: number): TurnTakingEvent | null => {
    bargeSince = null;
    barged = false;
    if (at - speechAt > settings.dipMs) {
      aboveSince = null;
      return pause(at);
    }
    quietSince = null;
    if (speaking) return null;
    aboveSince ??= at;
    if (at - aboveSince < settings.minSpeechMs) return null;
    speaking = true;
    spokeFrom = aboveSince;
    aboveSince = null;
    return { kind: 'speech-start' };
  };
  return {
    /** One sample at instant `at` (ms); returns the event it completes, if any. */
    feed({
      at,
      level,
      aiPlaying,
    }: {
      readonly at: number;
      /** The frame's RMS level, or null when no fresh audio arrived. */
      readonly level: number | null;
      readonly aiPlaying: boolean;
    }): TurnTakingEvent | null {
      if (level === null) return unheard(at);
      // Frames further apart than a dip are not one stretch of sound: what
      // came before the gap sustains nothing after it.
      if (at - heardAt > settings.dipMs) {
        aboveSince = null;
        bargeSince = null;
      }
      heardAt = at;
      if (level >= settings.speechLevel) speechAt = at;
      if (level >= settings.bargeLevel) bargeAt = at;
      // Only a frame counted as the peer's own speech moves the instant they
      // last spoke: while the bot plays, that is a barge-in level, since a
      // lower one may be the bot's echo.
      if (level >= (aiPlaying ? settings.bargeLevel : settings.speechLevel))
        spokeUntil = at;
      const event = aiPlaying ? whilePlaying(at) : whileListening(at);
      if (event) return event;
      if (!speaking || sustained || spokeForMs() < settings.briefSpeechMs)
        return null;
      sustained = true;
      return { kind: 'sustained' };
    },
    /** Whether the peer is mid-turn: speech started and its turn has not ended. */
    speaking: () => speaking,
  };
}
