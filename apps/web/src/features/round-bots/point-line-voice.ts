import type { BotPublicationScope } from '@daisy/db/bot-publication';
import {
  oneSentence,
  pointLineWords,
  type PointLine,
} from './model/point-line';
import type { PhraseSource } from './phrase-source';
import type { BotSpeechJob } from './publication';

type Claim = { readonly scope: BotPublicationScope; readonly token: string };

/**
 * A point of information's one line, bought and voiced (BOTI-3, BOTI-4):
 * its language answer generated, trimmed to one sentence and settled, then
 * voiced and settled. Both are bought under the point's own window, never
 * the floor's, since an opponent prepares its question before it holds one.
 */
export function createPointLineVoice(input: {
  readonly generate: (
    scope: BotPublicationScope,
    token: string,
    signal: AbortSignal,
    to: PointLine,
  ) => Promise<{
    readonly value: { readonly phrases: PhraseSource };
    readonly settle: () => Promise<void>;
    readonly close: () => Promise<void>;
  }>;
  readonly synthesize: (
    scope: BotPublicationScope,
    token: string,
    phraseId: string,
    text: string,
    signal: AbortSignal,
    line: 'point',
  ) => Promise<{
    readonly value: BotSpeechJob;
    readonly settle: () => Promise<void>;
  }>;
  readonly nextId: () => string;
  /** A usage record that failed after its line was voiced (`stage` record). */
  readonly failed: (error: unknown, stage: string) => void;
}) {
  /** Usage records still landing, each after its line was handed back. */
  const recording = new Set<Promise<void>>();
  const record = (close: () => Promise<void>) => {
    const pending: Promise<void> = close()
      .catch((error: unknown) => input.failed(error, 'record'))
      .finally(() => recording.delete(pending));
    recording.add(pending);
  };
  /** A point's text voiced and settled. */
  const voiced = async (claim: Claim, text: string, signal: AbortSignal) => {
    const voice = await input.synthesize(
      claim.scope,
      claim.token,
      input.nextId(),
      text,
      signal,
      'point',
    );
    await voice.settle();
    return voice.value;
  };
  /** One point line: generated, trimmed to one sentence and voiced, both settled. */
  const line = async (claim: Claim, of: PointLine, signal: AbortSignal) => {
    const answer = await input.generate(claim.scope, claim.token, signal, of);
    const text =
      answer.value.phrases.ready(0) ?? (await answer.value.phrases.at(0));
    // The answer is never abandoned: an abandoned one is refused as
    // cancelled when it settles. Its stream runs to its end on its own (its
    // tokens are bounded to about one sentence) and its usage is recorded
    // once, never holding up the line or discarding it when the record
    // fails; the claim's stop awaits it (`drain`).
    await answer.settle();
    record(answer.close);
    const said =
      text === null ? null : oneSentence(text, pointLineWords[of.kind]);
    return said === null ? null : voiced(claim, said, signal);
  };
  return {
    line,
    voiced,
    /** Waits out every usage record still landing: the claim's stop awaits it. */
    async drain() {
      while (recording.size > 0) await Promise.all([...recording]);
    },
  };
}
