import { afterMs, type Waits } from '@daisy/clock';
import type { RoundCommandEnvelope } from '@daisy/protocol/round-command';
import { repeatEvery, type RepeatWorker } from '@daisy/worker';
import { pressEnvelope, pressOutcomeOf } from './model/floor-press';
import type { FloorView } from './model/floor-view';
import {
  holdsSpeech,
  initialPointPart,
  nextPointPart,
  replyToSay,
  type PointEffect,
  type PointEvent,
  type PointPart,
  type PointRules,
} from './model/point-part';
import type { PointLine } from './model/point-line';
import type { BotSpeechJob } from './publication';

/** How often a played question is checked for audio still playing out. */
const AUDIBLE_POLL_MS = 20;

/**
 * A bot seat's points of information (BOTI-1 to BOTI-5): the interpreter of
 * its pure point part (`model/point-part.ts`). It reads the stored Round on
 * its own cadence, steps the part with what changed, and performs what the
 * part asks: a press through the shared Round command path as the seat's
 * own participant, a line prepared or played, a timer. It decides nothing
 * itself: every press is the part's, from the stored Round.
 *
 * The speech's owner asks it at each sentence boundary (`boundary`): it
 * answers standing offers there, holds the speech while a point holds the
 * floor, and hands back the reply to say before the speech resumes.
 */
/** Whether `signal` has aborted, read at the call rather than narrowed from an earlier read. */
const abortedNow = (signal: AbortSignal): boolean => signal.aborted;

export function createSeatPoints(input: {
  readonly rules: PointRules;
  /** The seat's read of its speech's points, as stored. */
  readonly readFloor: () => Promise<FloorView>;
  /** The shared Round command path, bound to this claim's own participant. */
  readonly press: (envelope: RoundCommandEnvelope) => Promise<unknown>;
  /**
   * Generates one point line and voices it whole, both settled: resolves
   * with the job, or null when there was nothing to say. A reply first
   * waits for the holder's words to reach the transcript.
   */
  readonly prepareLine: (
    line: PointLine,
    signal: AbortSignal,
  ) => Promise<BotSpeechJob | null>;
  /** Voices the fixed "Thank you." (the reply's stand-in), at the grant. */
  readonly thanks: (signal: AbortSignal) => Promise<BotSpeechJob>;
  /** Plays the opponent's question; resolves when it ended, whole or not. */
  readonly ask: (
    job: BotSpeechJob,
    signal: AbortSignal,
    stopAtMs: number,
  ) => Promise<unknown>;
  /** Whether audio handed to the claim's track is still playing out. */
  readonly audible: () => boolean;
  /** The point's end on this scale, from its grant: the question's hard stop. */
  readonly maxDurationMs: number;
  readonly nextId: () => string;
  readonly waits: Waits;
  readonly pollMs: number;
  /** `stage` names the work that failed: read, press, prepare or ask. */
  readonly failed: (error: unknown, stage: string) => void;
}) {
  const { rules } = input;
  let part: PointPart = initialPointPart(rules);
  let last: FloorView | null = null;
  /** The database clock less the monotonic one, from the latest read. */
  let offsetMs = 0;
  let line: BotSpeechJob | null = null;
  /** This point's "Thank you.", voiced at its grant; cleared once a reply is said. */
  let thanks: Promise<BotSpeechJob | null> | null = null;
  let lineWork: AbortController | null = null;
  let timer: (() => void) | null = null;
  let changed: (() => void)[] = [];
  const stopped = new AbortController();
  const dbNow = () => input.waits.nowMs() + offsetMs;

  const step = (event: PointEvent) => {
    const next = nextPointPart(part, event, rules, last);
    if (event.type === 'read') last = event.view;
    part = next.part;
    for (const effect of next.effects) perform(effect);
    const waiting = changed;
    changed = [];
    for (const release of waiting) release();
  };

  const drop = () => {
    lineWork?.abort();
    lineWork = null;
    line = null;
  };
  /** Prepares a line on its own stop, which a drop or the seat's stop aborts. */
  const prepare = (of: PointLine) => {
    drop();
    const work = new AbortController();
    lineWork = work;
    const signal = AbortSignal.any([work.signal, stopped.signal]);
    void input.prepareLine(of, signal).then(
      (job) => {
        if (lineWork !== work || signal.aborted) return;
        line = job;
        step({ type: job === null ? 'line-failed' : 'line-ready' });
      },
      (error: unknown) => {
        if (lineWork !== work || signal.aborted) return;
        input.failed(error, 'prepare');
        step({ type: 'line-failed' });
      },
    );
  };
  const perform = (effect: PointEffect) => {
    switch (effect.kind) {
      case 'press': {
        const envelope = pressEnvelope(effect.press, {
          participantId: rules.self,
          sequence: rules.sequence,
          expectedVersion: effect.expectedVersion,
          commandId: input.nextId(),
        });
        void input.press(envelope).then(
          () => step({ type: 'answered', outcome: 'committed' }),
          (error: unknown) => {
            const outcome = pressOutcomeOf({ ok: false, error });
            if (outcome === 'unknown') input.failed(error, 'press');
            step({ type: 'answered', outcome });
          },
        );
        return;
      }
      case 'prepare-question':
        return prepare({ kind: 'point-question' });
      case 'prepare-reply':
        thanks = input.thanks(stopped.signal).catch((error: unknown) => {
          input.failed(error, 'prepare');
          return null;
        });
        return prepare({ kind: 'point-reply', holder: effect.holder });
      case 'ask':
        return void ask();
      case 'drop-line':
        return drop();
      case 'wake-at': {
        timer?.();
        timer = afterMs(input.waits, effect.atMs - dbNow(), () => {
          timer = null;
          step({ type: 'due', nowMs: dbNow() });
        });
        return;
      }
    }
  };
  /** The question plays at once when in hand; a restarted holder prepares it first. */
  const ask = async () => {
    const holderGrant =
      last?.interjection.phase === 'speaking'
        ? last.interjection.grantedAtMs
        : dbNow();
    const stopAtMs = holderGrant + input.maxDurationMs - offsetMs;
    try {
      const job =
        line ??
        (await input.prepareLine({ kind: 'point-question' }, stopped.signal));
      line = null;
      if (job !== null && !stopped.signal.aborted)
        await input.ask(
          { ...job, phraseId: input.nextId() },
          stopped.signal,
          stopAtMs,
        );
      // The line finishes when its audio has played out, not when it was handed over.
      while (input.audible() && !stopped.signal.aborted)
        await input.waits.sleep(AUDIBLE_POLL_MS, stopped.signal);
    } catch (error) {
      input.failed(error, 'ask');
    }
    if (!stopped.signal.aborted) step({ type: 'line-said' });
  };
  const read = async () => {
    const startedAt = input.waits.nowMs();
    let view: FloorView;
    try {
      view = await input.readFloor();
    } catch (error) {
      input.failed(error, 'read');
      return;
    }
    if (stopped.signal.aborted) return;
    offsetMs = view.nowMs - startedAt;
    step({ type: 'read', before: last, view });
  };
  let poller: RepeatWorker | null = null;
  /** Waits until the part changes, or the turn or the seat stops; it leaves no listener behind. */
  const nextChange = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      const done = () => {
        signal.removeEventListener('abort', done);
        stopped.signal.removeEventListener('abort', done);
        changed = changed.filter((release) => release !== done);
        resolve();
      };
      changed.push(done);
      signal.addEventListener('abort', done, { once: true });
      stopped.signal.addEventListener('abort', done, { once: true });
    });
  /** The point's "Thank you.", waited for if it is still being voiced, unless the turn stops. */
  const standIn = async (signal: AbortSignal) => {
    const pending = thanks;
    if (pending === null) return null;
    const aborted = Promise.withResolvers<null>();
    const abort = () => aborted.resolve(null);
    signal.addEventListener('abort', abort, { once: true });
    try {
      return await Promise.race([pending, aborted.promise]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  };
  /** Holds while a point holds the speech, then hands back the reply (or "Thank you.") to say. */
  const heldReply = async (
    signal: AbortSignal,
  ): Promise<BotSpeechJob | null> => {
    while (holdsSpeech(part) && !signal.aborted && !stopped.signal.aborted)
      await nextChange(signal);
    const say = replyToSay(part);
    if (say === null || signal.aborted) return null;
    const job = say === 'reply' ? line : await standIn(signal);
    // Each point's reply and stand-in are its own: neither outlives it.
    line = null;
    thanks = null;
    step({ type: 'line-said' });
    // Read live: the abort can land while the stand-in is awaited.
    return job === null || abortedNow(signal)
      ? null
      : { ...job, phraseId: input.nextId() };
  };
  return {
    start() {
      poller = repeatEvery({
        waits: input.waits,
        everyMs: input.pollMs,
        run: read,
        failed: (error) => input.failed(error, 'read'),
      });
    },
    /**
     * The owner's sentence boundary: standing offers are answered here, the
     * speech holds while a point holds the floor, and the reply (or "Thank
     * you.") comes back to be said before the speech resumes from its cursor.
     */
    async boundary(signal: AbortSignal): Promise<BotSpeechJob | null> {
      step({ type: 'boundary', nowMs: dbNow() });
      return heldReply(signal);
    },
    /**
     * The owner's speech said its last phrase: a point it granted is let
     * finish and its reply comes back to be said; from then on it takes no
     * point and declines each offer at once (BOTI-2).
     */
    async finished(signal: AbortSignal): Promise<BotSpeechJob | null> {
      const reply = await heldReply(signal);
      step({ type: 'speech-done' });
      return reply;
    },
    /** The owner's speech ended with nothing more to say: it declines every offer from now on. */
    over() {
      step({ type: 'speech-done' });
    },
    async stop() {
      stopped.abort();
      timer?.();
      drop();
      await poller?.stop();
      for (const release of changed) release();
      changed = [];
    },
  };
}
