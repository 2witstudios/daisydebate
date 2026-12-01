import type { BotPublicationScope } from '@daisy/db/bot-publication';
import { createAppError, isAppError } from '@daisy/errors';
import type { Waits } from '@daisy/clock';
import { retryPauseMs, type DutyEvent, type Owed } from './duty';
import { rebuiltSpeakerState, type SegmentRecord } from './rebuilt-duty';
import {
  speechStateFrom,
  nextSpeechState,
  nextSpeechWork,
  phraseAt,
  hasBought,
  hasVoice,
  isPublishing,
  needsLine,
  openingToHold,
  awaitsFloor,
  interjectionToHear,
  lastTailWasCut,
  phraseVerdict,
  heardSome,
  reportsCut,
  setbackOf,
  stopAt,
  tailWasCut,
  voicesToBuy,
  type SpeechEffect,
  type SpeechEvent,
} from './model/speech-state';
import type { PhraseSource } from './phrase-source';
import { createSelfWake } from './self-wake';
import { unlessAborted } from './abortable';
import type { BotPublisher, BotSpeechJob } from './publication';

/** A provider answer held in memory until its usage and authority settle. */
type Answer<T> = {
  readonly value: T;
  /** Idempotent: safe to call again after a refusal. */
  readonly settle: () => Promise<void>;
};
/**
 * One language answer: its phrases as they are produced, and its usage. A
 * `pass` has none: the peer's words asked nothing of this seat.
 */
type Generated = Answer<{
  readonly phrases: PhraseSource;
  readonly pass: boolean;
}> & {
  /**
   * Records the answer's usage once it has ended. Idempotent: safe to call
   * again after a refusal, and it never asks the provider again.
   */
  readonly close: () => Promise<void>;
  /**
   * The answer will not be said any further: an answer still being written
   * stops, freeing its provider slot. What it already cost still settles.
   */
  readonly abandon: () => void;
};
const STOPPED = 'Bot publication stopped before the phrase was sent';
/** How many ended peer turns the timing trace remembers. */
const TRACED_TURNS = 8;
/** What the seat's hearing reports about one peer. */
export type PeerActivity =
  | {
      readonly kind: 'speech-start' | 'barge-in' | 'sustained' | 'unknown';
      readonly peer: string;
    }
  | {
      readonly kind: 'end-of-turn';
      readonly peer: string;
      /** The server instant that peer last spoke. */
      readonly spokeUntilMs: number;
      /** How long their speech in the turn lasted, first frame to last. */
      readonly spokeForMs: number;
      /** How long ago they last spoke, as the hearing timed their turn's end. */
      readonly silentForMs: number;
    };
/**
 * One speaking turn at a time per owned claim. Duty and paid receipt progress live in one
 * pure speech state (`model/speech-state.ts`); this interprets its directives.
 *
 * An answer is a phrase source: its phrases are voiced and played as they are
 * produced, so a speech starts with its first sentence, not its last. Each
 * phrase is authored into the transcript as it plays (ADR 0122), and the next
 * phrases are voiced while the current one plays, so there is no gap between
 * them. A speech buys one provider answer and keeps it through every failure
 * until it is delivered, so a retry resumes at the failed phrase and no answer
 * is bought twice; a phrase cut by a failure is said again whole, as a new
 * line. A claim that starts over a speech its seat has already begun buys
 * one continuation instead, which never repeats a line said (ADR 0950). An
 * answer that stops short is spoken to its last whole phrase and ends there. Refused authority and refused pool admission wait without
 * spending an attempt, and the speaker wakes itself again shortly; a final
 * refusal ends the speech. The speaker never issues floor commands or touches
 * control receipts.
 *
 * In cross-examination a peer who talks over the bot hushes only the phrase
 * in play: the turn keeps its answer and its voices, waits for that peer's
 * turn to end, and then says the phrase again and goes on, unless that turn
 * proved one to answer, which replaces it.
 */
export function createBotSpeaker(input: {
  readonly claim: {
    readonly scope: BotPublicationScope;
    readonly token: string;
    readonly segmentType: 'speech' | 'cross_ex';
    /** The scheduled seat asks first; every other cross-examination seat waits. */
    readonly opensExchange: boolean;
  };
  /**
   * What the stored Round held for this segment when the claim started: a
   * restarted seat resumes its duty from it (INTX-20).
   */
  readonly resumed: SegmentRecord;
  /**
   * Opens the answer to `to`; resolves once its first phrase exists, or it
   * ended. `heard` is false when a peer's latest words had not reached the
   * transcript by the time the wait for them ran out.
   */
  readonly generate: (
    scope: BotPublicationScope,
    token: string,
    signal: AbortSignal,
    to: Owed,
    heard: boolean,
  ) => Promise<Generated>;
  /**
   * Resolves `heard` once that peer's own words up to `spokeUntilMs` are in
   * the transcript, or `unheard` once capture says the sound held none or
   * the wait has run long enough (sooner for a `brief` sound, which may
   * hold none); it never rejects.
   */
  readonly heard: (
    turn: Extract<Owed, { kind: 'peer-turn' }>,
    signal: AbortSignal,
  ) => Promise<'heard' | 'unheard'>;
  /** Wakes the speaker again after a refusal, and after an unanswered question. */
  readonly waits: Waits;
  readonly synthesize: (
    scope: BotPublicationScope,
    token: string,
    phraseId: string,
    text: string,
    signal: AbortSignal,
  ) => Promise<Answer<BotSpeechJob>>;
  /**
   * The claim's publisher (`publication.ts`): what the speaker asks of it,
   * and the two facts it reads back about the lines it closed.
   */
  readonly publication: Pick<
    BotPublisher,
    | 'deadline'
    | 'lineClosed'
    | 'tailCut'
    | 'played'
    | 'audible'
    | 'queuedMs'
    | 'silence'
    | 'writeAhead'
    | 'discard'
    | 'publish'
  >;
  /**
   * The seat's points of information, when its Round takes bot points and
   * it owns this speech (BOTI-3): asked at each sentence boundary, it holds
   * the speech while a point holds the floor and hands back the reply to
   * say before the speech resumes from its cursor. The plan, the voices in
   * hand and the cursor are kept through the hold.
   */
  readonly points?: {
    readonly boundary: (signal: AbortSignal) => Promise<BotSpeechJob | null>;
    /**
     * After the speech's last phrase: a point it granted is let finish and
     * its reply handed back; from then on it declines every offer.
     */
    readonly finished: (signal: AbortSignal) => Promise<BotSpeechJob | null>;
    /** The speech ended with nothing more to say, however it ended. */
    readonly over: () => void;
  };
  readonly nextId: () => string;
  readonly maxAttempts: number;
  /**
   * Whether a refusal is the provider budget being full: backpressure that
   * clears by itself, so what was bought is kept, in cross-examination too.
   */
  readonly busy: (error: unknown) => boolean;
  /** `stage` names the work that failed: generate, synthesize or publish. */
  readonly failed: (error: unknown, stage: string) => void;
  /**
   * A trace of how long a turn took: the wait for its answer's first phrase
   * (`answer.language`) and first voice (`answer.voice`), how long after the
   * peer last spoke its audio was asked for (`answer.started`; for the seat's
   * own opening or pressed question, how long after the turn began), and how
   * long a talk-over kept it quiet before it went on (`answer.resumed`).
   * Names and milliseconds only.
   */
  readonly observed: (operation: string, durationMs: number) => void;
}) {
  const { scope, token, segmentType, opensExchange } = input.claim;
  const crossEx = segmentType === 'cross_ex';
  const rules = {
    crossEx,
    asks: opensExchange,
    maxAttempts: input.maxAttempts,
  };
  let state = speechStateFrom(rebuiltSpeakerState(rules, input.resumed));
  // Paid answers and pending I/O are resources keyed by the pure receipt ledger.
  const freshGoods = () => ({
    generated: null as Generated | null,
    voices: new Map<number, Answer<BotSpeechJob>>(),
    buying: new Map<number, Promise<void>>(),
    voicing: new AbortController(),
    /** Whether this answer's first audio has been traced. */
    started: false,
  });
  let goods = freshGoods();
  // The running turn's abort and its end: resources, not progress.
  let running: { abort: AbortController; done: Promise<void> } | null = null;
  // The stop of the phrase being published: a hush ends that phrase alone.
  let phraseStop: AbortController | null = null;
  // What the trace times from, on this process's clock: when each peer whose
  // turn ended lately last spoke, by the instant that names the turn, and
  // when a talk-over hushed the bot.
  const lastSpoke = new Map<number, number>();
  let hushedAtMs: number | null = null;
  /** Traces `operation` as having taken `durationMs`; its fault fails nothing. */
  const observe = (operation: string, durationMs: number) => {
    try {
      input.observed(operation, Math.max(0, Math.round(durationMs)));
    } catch {
      /* A trace is best effort. */
    }
  };
  const since = (atMs: number) => input.waits.nowMs() - atMs;
  // Woken whenever the duty changes, so a wait for the floor reads the state again.
  let floorWaiters: (() => void)[] = [];
  const record = (event: SpeechEvent) => {
    const next = nextSpeechState(state, event);
    state = next.state;
    return next.effects;
  };
  const work = (stage: 'generate' | 'synthesize' | 'publish') =>
    record({ type: 'work', stage });
  const unlessStopped = <T>(pending: Promise<T>, signal: AbortSignal) =>
    unlessAborted(pending, signal, STOPPED);
  const voiceLength = (job: BotSpeechJob) =>
    (job.pcm.length / job.sampleRate) * 1000;
  const prepareAhead = (index: number) => {
    if (!isPublishing(state) || phraseAt(state, index)?.status !== 'settled')
      return;
    // The settled voice's paid answer: the state said it is in hand.
    const answer = goods.voices.get(index);
    if (!answer) return;
    if (needsLine(state, index, input.publication.lineClosed))
      record({
        type: 'line',
        generation: state.generation,
        index,
        lineId: input.nextId(),
      });
    const lineId = phraseAt(state, index)?.lineId;
    if (lineId !== null && lineId !== undefined)
      input.publication.writeAhead({ ...answer.value, phraseId: lineId });
  };
  const buyVoice = (
    phrases: PhraseSource,
    text: string,
    index: number,
    signal: AbortSignal,
  ) => {
    const current = goods;
    const generation = state.generation;
    record({
      type: 'voice-requested',
      generation,
      index,
      lineId: input.nextId(),
    });
    const voicing = current.voicing.signal;
    const pending = (async () => {
      let answer: Answer<BotSpeechJob>;
      try {
        answer = await input.synthesize(
          scope,
          token,
          input.nextId(),
          text,
          AbortSignal.any([signal, voicing]),
        );
      } catch (error) {
        record({ type: 'voice-failed', generation, index });
        throw error;
      }
      current.voices.set(index, answer);
      record({
        type: 'voice-received',
        generation,
        index,
        durationMs: voiceLength(answer.value),
      });
      const live = () =>
        state.generation === generation && state.turn.voicing === 'open';
      if (live() && !signal.aborted) voiceAhead(phrases, signal);
      // A paid receipt settles even if its generation was replaced meanwhile.
      record({ type: 'voice-settling', generation, index });
      try {
        await answer.settle();
      } catch (error) {
        record({ type: 'voice-unsettled', generation, index });
        throw error;
      }
      record({ type: 'voice-settled', generation, index });
      if (state.generation === generation && index === state.turn.cursor + 1)
        prepareAhead(index);
    })();
    current.buying.set(index, pending);
    pending.catch(() => undefined);
    return pending;
  };
  const voiceWhenProduced = (
    phrases: PhraseSource,
    index: number,
    signal: AbortSignal,
  ) => {
    if (phrases.ended() || state.turn.awaiting === index) return;
    const generation = state.generation;
    record({ type: 'await-phrase', generation, index });
    void phrases.at(index).then((text) => {
      if (state.generation !== generation || state.turn.awaiting !== index)
        return;
      record({ type: 'await-phrase', generation, index: null });
      if (text !== null && !signal.aborted && state.turn.voicing === 'open')
        voiceAhead(phrases, signal);
    });
  };
  const voiceAhead = (phrases: PhraseSource, signal: AbortSignal) => {
    for (const index of voicesToBuy(state)) {
      const text = phrases.ready(index);
      if (text === undefined) return voiceWhenProduced(phrases, index, signal);
      void buyVoice(phrases, text, index, signal);
    }
  };
  const take = async (
    phrases: PhraseSource,
    text: string,
    signal: AbortSignal,
  ) => {
    const index = state.turn.cursor;
    if (phraseAt(state, index)) {
      voiceAhead(phrases, signal);
      await goods.buying.get(index)?.catch(() => undefined);
    }
    if (!hasVoice(state, index)) {
      const buying = buyVoice(phrases, text, index, signal);
      voiceAhead(phrases, signal);
      await buying;
    }
  };
  /** Waits on what the state says the opening is held for, until it says go. */
  const holdOpening = async (signal: AbortSignal) => {
    record({ type: 'opening-begins' });
    const stopped = Promise.withResolvers<void>();
    const stop = () => stopped.resolve();
    const isAborted = () => signal.aborted;
    signal.addEventListener('abort', stop, { once: true });
    try {
      for (
        let index = openingToHold(state, rules);
        index !== null && !signal.aborted;
        index = openingToHold(state, rules)
      ) {
        const pending = goods.buying.get(index)?.catch(() => undefined);
        await Promise.race([pending, stopped.promise]);
        // Read live: the abort can land while the voice is awaited.
        const held = !isAborted() && hasVoice(state, index);
        record({ type: 'opening-held', index, held });
      }
    } finally {
      signal.removeEventListener('abort', stop);
    }
  };
  /**
   * Waits while the state says a peer holds the floor, and then for the
   * words of an interjection: with words it was that peer's turn, and the
   * duty stops this one.
   */
  const floorClear = async (signal: AbortSignal) => {
    for (;;) {
      while (awaitsFloor(state, rules))
        await unlessStopped(
          new Promise<void>((resolve) => floorWaiters.push(resolve)),
          signal,
        );
      if (signal.aborted) throw createAppError('CONFLICT', STOPPED);
      const cutIn = interjectionToHear(state);
      if (cutIn === null) return;
      const words = await unlessStopped(
        input.heard(
          { kind: 'peer-turn', ...cutIn, brief: true, onSilence: null },
          signal,
        ),
        signal,
      );
      apply({
        type: 'interjection-heard',
        spokeUntilMs: cutIn.spokeUntilMs,
        worded: words === 'heard',
      });
    }
  };
  const speak = async (signal: AbortSignal) => {
    const index = state.turn.cursor;
    const answer = hasVoice(state, index) ? goods.voices.get(index) : undefined;
    const stopAtMs = stopAt(state);
    if (!answer || stopAtMs === null) throw createAppError('CONFLICT', STOPPED);
    if (needsLine(state, index, input.publication.lineClosed))
      record({
        type: 'line',
        generation: state.generation,
        index,
        lineId: input.nextId(),
      });
    const lineId = phraseAt(state, index)?.lineId;
    if (lineId === null || lineId === undefined)
      throw createAppError('CONFLICT', STOPPED);
    record({ type: 'publishing', active: true });
    try {
      return await input.publication.publish(
        { ...answer.value, phraseId: lineId },
        signal,
        stopAtMs,
      );
    } finally {
      record({ type: 'publishing', active: false });
    }
  };
  /**
   * Waits until the audio handed over has played out. A turn's last phrase
   * is handed over before it is heard: a talk-over in that last moment is a
   * talk-over like any other, so the turn is not over until then.
   */
  const playedOut = async (signal: AbortSignal) => {
    for (
      let ms = input.publication.queuedMs();
      ms > 0 && !signal.aborted;
      ms = input.publication.queuedMs()
    )
      // At least one frame: the queue drains a frame at a time.
      await unlessStopped(input.waits.sleep(Math.max(10, ms), signal), signal);
    if (signal.aborted) throw createAppError('CONFLICT', STOPPED);
  };
  /** Says a point's reply between two phrases of the speech, under its hard stop. */
  const sayReply = async (job: BotSpeechJob, signal: AbortSignal) => {
    const stopAtMs = stopAt(state);
    if (stopAtMs === null) throw createAppError('CONFLICT', STOPPED);
    record({ type: 'publishing', active: true });
    try {
      return await input.publication.publish(job, signal, stopAtMs);
    } finally {
      record({ type: 'publishing', active: false });
    }
  };
  /** Steps back to a phrase whose queued tail was cut, to say it again; whether it did. */
  const stepBackIfTailCut = () => {
    if (!tailWasCut(state, rules, input.publication.tailCut)) return false;
    record({ type: 'tail-cut', generation: state.generation });
    return true;
  };
  const dropAhead = () => {
    goods.voicing.abort();
    record({ type: 'drop-ahead', generation: state.generation });
    input.publication.discard();
  };
  const resetProgress = () => {
    dropAhead();
    goods.generated?.abandon();
    goods = freshGoods();
    record({ type: 'reset' });
  };
  const deliver = async (
    signal: AbortSignal,
    to: Owed,
  ): Promise<'delivered' | 'passed'> => {
    const current = goods;
    const generation = state.generation;
    const beganAtMs = input.waits.nowMs();
    work('generate');
    if (nextSpeechWork(state, { text: '' }).type === 'generate') {
      const words =
        to.kind === 'peer-turn'
          ? await unlessStopped(input.heard(to, signal), signal)
          : 'heard';
      // Only a sound: nothing is bought for it.
      if (to.kind === 'peer-turn' && to.brief && words === 'unheard')
        return 'passed';
      record({ type: 'language-requested', generation });
      const askedAtMs = input.waits.nowMs();
      current.generated = await input.generate(
        scope,
        token,
        signal,
        to,
        words === 'heard',
      );
      observe('answer.language', since(askedAtMs));
      record({ type: 'language-received', generation });
    }
    if (!current.generated) throw createAppError('CONFLICT', STOPPED);
    if (nextSpeechWork(state, { text: '' }).type === 'settle-language') {
      await current.generated.settle();
      record({ type: 'language-settled', generation });
    }
    const { phrases } = current.generated.value;
    work('publish');
    // The speech's hard stop is read beside its first voice: only the first
    // phrase's start waits on the read, and it verifies the claim as it goes.
    // A read that lands after its turn was stopped or replaced records
    // nothing, so it never overwrites the stop the newer turn read.
    const due = input.publication.deadline().then((atMs) => {
      if (!signal.aborted && state.generation === generation)
        record({ type: 'deadline', atMs });
    });
    due.catch(() => undefined);
    for (;;) {
      const text =
        phrases.ready(state.turn.cursor) ??
        (await unlessStopped(phrases.at(state.turn.cursor), signal));
      const next = nextSpeechWork(state, { text });
      switch (next.type) {
        case 'generate':
        case 'settle-language':
          throw createAppError('CONFLICT', STOPPED);
        case 'finish': {
          if (crossEx) {
            await playedOut(signal);
            // Its last phrase was talked over before it was heard.
            if (lastTailWasCut(state, rules, input.publication.tailCut)) {
              record({ type: 'tail-cut', generation });
              continue;
            }
          }
          dropAhead();
          // A point granted during the last phrase is still answered.
          if (input.points) {
            work('publish');
            await due;
            const reply = await unlessStopped(
              input.points.finished(signal),
              signal,
            );
            if (reply !== null) await sayReply(reply, signal);
          }
          const cut = phrases.cutBy();
          if (cut && reportsCut(state)) {
            record({ type: 'cut-reported', generation });
            input.failed(cut.error, 'generate');
          }
          work('generate');
          await current.generated.close();
          return current.generated.value.pass ? 'passed' : 'delivered';
        }
        case 'await-voice':
        case 'voice': {
          work('synthesize');
          if (text === null) throw createAppError('CONFLICT', STOPPED);
          const voicedAtMs = input.waits.nowMs();
          const opening = state.turn.cursor === 0 && !current.started;
          await take(phrases, text, signal);
          if (opening) observe('answer.voice', since(voicedAtMs));
          continue;
        }
        case 'settle-voice': {
          work('synthesize');
          const index = state.turn.cursor;
          await current.voices.get(index)?.settle();
          record({ type: 'voice-settled', generation, index });
          continue;
        }
        case 'publish': {
          work('synthesize');
          voiceAhead(phrases, signal);
          // The hard stop is read before the floor is: a peer who began
          // while the read was pending is waited out, never started over.
          await due;
          await holdOpening(signal);
          await floorClear(signal);
          // A tail silenced while the turn waited is said again first.
          if (stepBackIfTailCut()) continue;
          work('publish');
          if (input.points) {
            const reply = await unlessStopped(
              input.points.boundary(signal),
              signal,
            );
            if (
              reply !== null &&
              phraseVerdict(await sayReply(reply, signal), rules, false) ===
                'segment-ended'
            ) {
              dropAhead();
              return 'delivered';
            }
          }
          // From the peer's last word, or from the start of a turn the seat
          // opened itself, to this request for audio.
          const waitedMs = since(
            (to.kind === 'peer-turn'
              ? lastSpoke.get(to.spokeUntilMs)
              : undefined) ?? beganAtMs,
          );
          if (hushedAtMs !== null) {
            observe('answer.resumed', since(hushedAtMs));
            hushedAtMs = null;
          }
          const hush = new AbortController();
          const hushed = () => hush.signal.aborted && !signal.aborted;
          phraseStop = hush;
          const speaking = speak(AbortSignal.any([signal, hush.signal]));
          prepareAhead(state.turn.cursor + 1);
          const outcome = await speaking
            .catch((error: unknown) => {
              // A hush can land before the publish has an outcome to give
              // (its line still being written): what played of it then is
              // the publisher's own account. Any other failure is a failure.
              const lineId = phraseAt(state, state.turn.cursor)?.lineId;
              if (hushed() && isAppError(error) && error.code === 'CONFLICT')
                return {
                  complete: false as const,
                  segmentEnded: false as const,
                  played: lineId ? input.publication.played(lineId) : 0,
                };
              stepBackIfTailCut();
              throw error;
            })
            .finally(() => {
              if (phraseStop === hush) phraseStop = null;
            });
          if (!current.started && (outcome.complete || heardSome(outcome))) {
            current.started = true;
            observe('answer.started', waitedMs);
          }
          const verdict = phraseVerdict(outcome, rules, hushed());
          if (verdict === 'segment-ended') {
            dropAhead();
            return 'delivered';
          }
          if (verdict === 'stopped') throw createAppError('CONFLICT', STOPPED);
          // Hushed mid-phrase: its line is cut at the words that played, and
          // it is said again whole once the floor is free.
          if (verdict === 'say-again') {
            stepBackIfTailCut();
            continue;
          }
          record({ type: 'phrase-sent', generation });
          // Paid voices the state no longer keeps are released.
          for (const index of current.voices.keys())
            if (!phraseAt(state, index)) {
              current.voices.delete(index);
              current.buying.delete(index);
            }
          apply({ type: 'phrase-said' });
        }
      }
    }
  };
  const cancel = () => running?.abort.abort();
  const effect = (kind: SpeechEffect) => {
    switch (kind) {
      case 'start':
        return start();
      case 'restart':
        return cancel();
      case 'hush':
        if (phraseStop) hushedAtMs ??= input.waits.nowMs();
        return phraseStop?.abort();
      case 'drop':
        return resetProgress();
      case 'silence':
        return input.publication.silence();
      case 'retry-soon':
        return selfWake.pauseFor(retryPauseMs(state.duty));
      case 'await-reply':
        return selfWake.awaitReply();
      case 'stop-awaiting-reply':
        return selfWake.stopAwaitingReply();
      case 'stop-pause':
        return selfWake.stopPause();
      case 'floor-free': {
        const waiting = floorWaiters;
        floorWaiters = [];
        for (const release of waiting) release();
        return;
      }
    }
  };
  const apply = (event: DutyEvent) => {
    for (const kind of record({ type: 'duty', event, rules })) effect(kind);
    // A speech over, however it ended, takes no point it could not resume after.
    if (state.duty.status === 'over') input.points?.over();
  };
  const recover = (error: unknown, stage: string) => {
    const phrases = goods.generated?.value.phrases;
    const setback = setbackOf(error, {
      busy: input.busy(error),
      unusable:
        phrases !== undefined &&
        phrases.ended() &&
        phrases.ready(0) === undefined,
    });
    if (setback.reported) input.failed(error, stage);
    apply(setback.event);
  };
  const turn = async (abort: AbortController, to: Owed) => {
    const ended = await deliver(abort.signal, to).then(
      (how) => ({ how }),
      (error: unknown) => ({ error }),
    );
    const stage = state.run.status === 'idle' ? 'generate' : state.run.stage;
    running = null;
    hushedAtMs = null;
    record({ type: 'run-ended' });
    if (abort.signal.aborted) resetProgress();
    else if ('error' in ended) recover(ended.error, stage);
    else apply({ type: ended.how });
    // The turn that replaced this one starts now, not at the seat's next pulse.
    wake();
  };
  const start = () => {
    if (state.duty.status !== 'speaking') return;
    const abort = new AbortController();
    work('generate');
    running = { abort, done: Promise.resolve() };
    running.done = turn(abort, state.duty.to);
  };
  const wake = () => {
    if (state.duty.status === 'over' || state.run.status !== 'idle') return;
    apply({ type: 'woke' });
  };
  const selfWake = createSelfWake({
    waits: input.waits,
    resume: () => {
      apply({ type: 'pause-ended' });
      wake();
    },
    unanswered: () => {
      apply({ type: 'silence-elapsed' });
      wake();
    },
  });
  return {
    wake,
    peer(activity: PeerActivity) {
      switch (activity.kind) {
        case 'unknown':
          return;
        case 'speech-start':
        case 'barge-in':
          return apply({
            type: 'peer-spoke',
            peer: activity.peer,
            audible: isPublishing(state) || input.publication.audible(),
            bought: hasBought(state),
          });
        case 'sustained':
          return apply({
            type: 'peer-spoke-on',
            peer: activity.peer,
            audible: isPublishing(state) || input.publication.audible(),
          });
        case 'end-of-turn':
          lastSpoke.set(
            activity.spokeUntilMs,
            input.waits.nowMs() - activity.silentForMs,
          );
          // Only the latest few turns can still be answered.
          for (const turn of [...lastSpoke.keys()].slice(0, -TRACED_TURNS))
            lastSpoke.delete(turn);
          apply({
            type: 'peer-turn-ended',
            peer: activity.peer,
            spokeUntilMs: activity.spokeUntilMs,
            spokeForMs: activity.spokeForMs,
          });
          // The answer it owes starts now, not at the seat's next pulse.
          return wake();
      }
    },
    playing: () => isPublishing(state) || input.publication.audible(),
    async stop() {
      const current = running;
      selfWake.stop();
      apply({ type: 'stopped' });
      await current?.done;
      dropAhead();
    },
  };
}
