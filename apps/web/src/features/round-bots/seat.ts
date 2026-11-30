import type { Waits } from '@daisy/clock';
import { repeatEvery, type RepeatWorker } from '@daisy/worker';

/** Joins one owned claim's receipts and speech; receipts never await model, media or relay work. */
export function createBotSeat(input: {
  readonly control: { readonly pulse: () => Promise<unknown> };
  readonly speaker: {
    readonly wake: () => void;
    readonly stop: () => Promise<void>;
  };
  /**
   * The claim's native publication: joined with the seat, ahead of speech,
   * and ended with it, after the speaker stops (ISSUE-514-r1).
   */
  readonly publication: {
    readonly start: () => void;
    readonly close: () => Promise<void>;
  };
  /**
   * The bot's own hearing, present only for cross-examination, where peer
   * activity can cancel a phrase: joined with the seat and ended with it
   * (ISSUE-764).
   */
  readonly feed: {
    readonly start: () => void;
    readonly poll: () => Promise<void>;
    readonly close: () => Promise<void>;
  } | null;
  /**
   * The seat's points of information, present only where its Round's frozen
   * fact says bots take points (BOTI-1): started with the seat, and stopped
   * after the speaker and before the publication closes.
   */
  readonly points: {
    readonly start: () => void;
    readonly stop: () => Promise<void>;
  } | null;
  readonly pollMs: number;
  readonly waits: Waits;
  /**
   * `stage` is poll when the bot's hearing failed, or close when the seat
   * could not close what it had started, on stop or after a failed start.
   * It must never throw (the worker sink guards itself), so every close is
   * attempted and a stop keeps the speaker's own error.
   */
  readonly failed: (error: unknown, stage: string) => void;
}) {
  /** One hearing poll; the cadence never overlaps two (skip, not queue). */
  const poll = async (): Promise<void> => {
    try {
      await input.feed?.poll();
      input.speaker.wake();
    } catch (error) {
      input.failed(error, 'poll');
    }
  };
  /**
   * Closes what the seat started, its publication and then its hearing.
   * Each close is attempted, and each failure is reported on its own (stage
   * close) with its own code; it never throws, so a stop keeps the speaker's
   * own error (ISSUE-789).
   */
  const closeStarted = async () => {
    const { publication, feed, points } = input;
    for (const close of [
      () => points?.stop(),
      () => publication.close(),
      () => feed?.close(),
    ])
      await Promise.resolve()
        .then(close)
        .catch((error: unknown) => input.failed(error, 'close'));
  };
  input.publication.start();
  let poller: RepeatWorker | null = null;
  try {
    input.points?.start();
    input.feed?.start();
    if (input.feed)
      poller = repeatEvery({
        waits: input.waits,
        everyMs: input.pollMs,
        run: poll,
        failed: (error) => input.failed(error, 'poll'),
      });
  } catch (error) {
    // A seat that fails to start owns nothing it started (ISSUE-789).
    void closeStarted();
    throw error;
  }
  return {
    pulse: () => {
      input.speaker.wake();
      return input.control.pulse();
    },
    async stop() {
      // Ends the cadence and waits out a poll in flight.
      await poller?.stop();
      try {
        await input.speaker.stop();
      } finally {
        await closeStarted();
      }
    },
  };
}
