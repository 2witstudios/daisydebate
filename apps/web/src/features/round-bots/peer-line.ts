import type { BotPublicationScope } from '@daisy/db/bot-publication';

/** How often the transcript is read while waiting. */
const READ_EVERY_MS = 100;
/** Past this the answer is made from what the transcript holds. */
const WAIT_AT_MOST_MS = 4000;
/**
 * A brief turn's word or two is transcribed sooner than a question, and it
 * may hold no words at all: past this it was only a sound.
 */
const WAIT_FOR_BRIEF_MS = 2500;

/**
 * Waits for a peer's own words to reach the transcript before a
 * cross-examination answer is made from it. Capture writes a line a few
 * seconds after its speaker stops, so an answer made at once would answer
 * the line before. Capture stays the one source of those words: this only
 * reads, at most for `WAIT_AT_MOST_MS` (less for a brief turn), and then
 * says whether the words were `heard` or the wait ran out `unheard`. An
 * answer to a turn goes ahead either way; a brief turn left unheard was only
 * a sound, and is owed nothing. It never rejects: a read that fails is asked
 * again until the wait is over.
 */
export function createPeerLineWait(input: {
  readonly claim: {
    readonly scope: BotPublicationScope;
    readonly token: string;
  };
  readonly readPeerLine: (
    scope: BotPublicationScope,
    token: string,
    peers: readonly string[],
    at: string,
  ) => Promise<boolean>;
  /** Resolves after `ms`, or at once when `signal` aborts. */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly monotonicNowMs: () => number;
  /**
   * The hearing's trace: how each wait ended (`line` or `cap`), how long it
   * took, and the Round it was in.
   */
  readonly observed: (
    operation: string,
    fields: { readonly durationMs: number; readonly roundId: string },
  ) => void;
}) {
  const { scope, token } = input.claim;
  return async (
    turn: {
      readonly peer: string;
      readonly spokeUntilMs: number;
      readonly brief: boolean;
    },
    signal: AbortSignal,
  ): Promise<'heard' | 'unheard'> => {
    const atMostMs = turn.brief ? WAIT_FOR_BRIEF_MS : WAIT_AT_MOST_MS;
    // The line that holds that instant, by capture's own account of its clips.
    const at = new Date(turn.spokeUntilMs).toISOString();
    const startedAt = input.monotonicNowMs();
    const elapsed = () => Math.round(input.monotonicNowMs() - startedAt);
    const waited = (outcome: 'line' | 'cap') => {
      try {
        input.observed(`line.${outcome}`, {
          durationMs: elapsed(),
          roundId: scope.roundId,
        });
      } catch {
        /* A trace is best effort: its fault never fails the turn. */
      }
    };
    // One deadline for the whole wait: a slow read never stretches it.
    const capped = input.sleep(atMostMs, signal).then(() => 'cap' as const);
    // Only the peer whose turn ended: another peer's line is not their words.
    const read = () =>
      Promise.race([input.readPeerLine(scope, token, [turn.peer], at), capped]);
    while (!signal.aborted) {
      // A read that fails (a full pool) is asked again at the next interval.
      const landed = await read().catch(() => false as const);
      if (landed === true) {
        waited('line');
        return 'heard';
      }
      if (landed === 'cap' || elapsed() + READ_EVERY_MS > atMostMs) break;
      await input.sleep(READ_EVERY_MS, signal);
    }
    if (!signal.aborted) waited('cap');
    return 'unheard';
  };
}
