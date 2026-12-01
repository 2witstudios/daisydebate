import {
  createPhraseStream,
  isDefiniteProviderFailure,
  isPass,
  type OpenRouter,
} from '@daisy/ai-voice';
import type {
  createBotPublicationOperations,
  BotPublicationScope,
} from '@daisy/db/bot-publication';
import type { RoundBotWorkerPolicy } from '@daisy/config';
import { afterMs, type Waits } from '@daisy/clock';
import { createAppError } from '@daisy/errors';
import { idSchema } from '@daisy/protocol/primitives';
import type { ProviderCall } from '../../server/provider-budget';
import type { Owed } from './duty';
import type { PointLine } from './model/point-line';
import { debaterPrompt } from './debater-prompt';
import { createPhraseSource } from './phrase-source';

type Producer = ReturnType<typeof createBotPublicationOperations>;
type Context = Awaited<ReturnType<Producer['beginGeneration']>>;
type Store = {
  readonly beginRoundBotGeneration: Producer['beginGeneration'];
  readonly finishRoundBotGeneration: Producer['finishGeneration'];
  /** A point's line re-checks the point's window, never the floor (BOTI-3, BOTI-4). */
  readonly verifyRoundBotPoint: Producer['verifyBotPoint'];
};
/** The segment a claim speaks in: a speech, or a cross-examination's exchange. */
type SegmentType = 'speech' | 'cross_ex';
function requireActive(signal: AbortSignal) {
  if (signal.aborted) throw createAppError('CONFLICT', 'Generation cancelled');
}
type Usage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly characters: number;
};
/**
 * The most tokens a point's line asks for (BOTI-3, BOTI-4), in place of the
 * speech's own bound: its one sentence is at most 20 words, about 30 tokens,
 * and a low reasoning effort spends a fifth or so of the bound before the
 * first word, so 400 leaves the sentence ample room while the stream still
 * ends within a second or two of it, instead of running on for a speech's
 * worth. Only the first sentence is ever said.
 */
export const POINT_LINE_MAX_TOKENS = 400;
/** How long after each refused usage record it is asked again, by itself. */
const SETTLE_AGAIN_AFTER_MS = [200, 400, 800, 1600, 3200];
const NO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, characters: 0 };
/**
 * A cross-examination phrase is about one sentence: the next is voiced
 * while it plays, and a phrase a peer talks over is short to say again.
 */
const CROSS_EX_PHRASE_CHARS = 90;
/** Only memory phrases/PCM leave this operation; capture owns durable transcript evidence. */
export function createBotGeneration(input: {
  readonly store: Store;
  readonly voice: () => Pick<OpenRouter, 'completeStreamed' | 'speakPcm'>;
  readonly withProvider: ProviderCall;
  /** Wall-clock epoch milliseconds, for the prompt's sense of the time. */
  readonly nowMs: () => number;
  /**
   * Monotonic time: the wait between two tries at recording usage, and the
   * watch that stops a language stream that has gone quiet.
   */
  readonly waits: Waits;
  /** How long a language stream may go without a word before it is stopped. */
  readonly stallMs: number;
  /**
   * The most a language answer may write, by segment: a speech fills
   * minutes, a cross-examination turn is a sentence or two.
   */
  readonly maxTokens: Readonly<Record<SegmentType, number>>;
  /** The language calls' reasoning effort, from the bot worker policy (ISSUE-1460). */
  readonly reasoning: RoundBotWorkerPolicy['reasoning'];
}) {
  if (
    ![input.maxTokens.speech, input.maxTokens.cross_ex].every(
      (limit) => Number.isSafeInteger(limit) && limit >= 1 && limit <= 16000,
    )
  )
    throw createAppError('VALIDATION');
  /**
   * One admitted provider call: the claim's authority and a durable request
   * intent first, then the vendor, inside the provider budget. It never
   * throws for the call itself: the outcome says whether the vendor certainly
   * did not serve it (`failed`) or may have (`unknown`), and `finish` records
   * whichever usage is then known.
   */
  /**
   * The authority a settlement reads again. A point's line re-checks the
   * point's own window (BOTI-3, BOTI-4): it is voiced before its seat holds
   * a floor, so no phrase authorization stands behind it yet. Any other
   * answer reads nothing here: the speaker's deadline read and each
   * phrase's own authorization verify the claim before a voice is said
   * (ADR 0122, ADR 0971).
   */
  const verifyFor = async (
    scope: BotPublicationScope,
    token: string,
    request: Parameters<Producer['beginGeneration']>[2],
  ) => {
    if (request.line === 'point')
      await input.store.verifyRoundBotPoint(scope, token);
  };
  const send = <P, R>(
    scope: BotPublicationScope,
    token: string,
    request: Parameters<Producer['beginGeneration']>[2],
    signal: AbortSignal,
    step: {
      /** Builds the provider request; a refusal here never reaches the vendor. */
      readonly buildProviderInput: (context: Context) => P;
      readonly call: (
        voice: ReturnType<typeof input.voice>,
        providerInput: P,
      ) => Promise<R>;
    },
  ) =>
    input.withProvider(signal, async () => {
      requireActive(signal);
      const voice = input.voice();
      const context = await input.store.beginRoundBotGeneration(
        scope,
        token,
        request,
      );
      const finish = (
        outcome: 'received' | 'failed' | 'unknown',
        usage: Usage,
      ) =>
        input.store.finishRoundBotGeneration(
          scope,
          context.execution,
          outcome,
          usage,
        );
      let sent = false;
      try {
        requireActive(signal);
        const providerInput = step.buildProviderInput(context);
        requireActive(signal);
        sent = true;
        const value = await step.call(voice, providerInput);
        return { finish, answer: { ok: true as const, value } };
      } catch (error) {
        // Certainly unserved only when never sent, or refused by the vendor.
        const outcome =
          !sent || isDefiniteProviderFailure(error)
            ? ('failed' as const)
            : ('unknown' as const);
        return { finish, answer: { ok: false as const, error, outcome } };
      }
    });
  const dispatch = <T, P>(
    scope: BotPublicationScope,
    token: string,
    request: Parameters<Producer['beginGeneration']>[2],
    signal: AbortSignal,
    step: {
      /** Builds the provider request; a refusal here never reaches the vendor. */
      readonly buildProviderInput: (context: Context) => P;
      readonly call: (
        voice: ReturnType<typeof input.voice>,
        providerInput: P,
      ) => Promise<{ value: T; usage: Usage }>;
    },
  ) =>
    send(scope, token, request, signal, step).then(({ finish, answer }) => {
      if (!answer.ok)
        // Settled failed with no usage, which gives the voice characters
        // back; an uncertain call keeps the characters it reserved.
        return finish(answer.outcome, {
          ...NO_USAGE,
          characters:
            answer.outcome === 'unknown' && request.kind === 'tts'
              ? request.characters
              : 0,
        }).then(() => {
          throw answer.error;
        });
      const result = answer.value;
      let finished = false;
      return {
        value: result.value,
        /**
         * Records the received usage once. A refused settlement is retried
         * alone: the provider is never asked again for an answer it already
         * gave (ISSUE-431-r4). Only a point's line reads its authority
         * again (`verifyFor`).
         */
        settle: async () => {
          if (!finished) {
            await finish('received', result.usage);
            finished = true;
          }
          requireActive(signal);
          await verifyFor(scope, token, request);
        },
      };
    });
  /**
   * Opens one language answer and streams it into a phrase source. The
   * provider slot is held until the stream ends. Usage is recorded once, when
   * it ends: received with the tokens the vendor reported, or failed or
   * unknown as for any call, with what was already produced left standing.
   *
   * An answer to a peer's turn may be a pass: the model's whole reply that
   * those words asked nothing of this seat. A pass produces no phrase and is
   * no failure; the seat's own opening and its pressed question never pass.
   */
  const generate = async (
    scope: BotPublicationScope,
    token: string,
    signal: AbortSignal,
    to: Owed | PointLine,
    {
      segmentType,
      heard,
    }: {
      readonly segmentType: SegmentType;
      /** Whether the peer's latest words reached the transcript first. */
      readonly heard: boolean;
    },
  ) => {
    const producer = createPhraseSource();
    const stream = createPhraseStream(
      segmentType === 'cross_ex' ? CROSS_EX_PHRASE_CHARS : undefined,
    );
    const mayPass = to.kind === 'peer-turn';
    let passed = false;
    let said = false;
    /** A first phrase that is the word "pass" alone: a pass only if nothing follows. */
    let held: string | null = null;
    /** Hands on the phrases written, unless the answer opened by passing. */
    const produce = (written: readonly string[]) => {
      const phrases = held === null ? written : [held, ...written];
      const [first] = phrases;
      if (passed || first === undefined) return;
      if (!said && mayPass) {
        const pass = isPass(first);
        if (pass === 'pass') {
          passed = true;
          return;
        }
        if (pass === 'alone' && phrases.length === 1) {
          held = first;
          return;
        }
      }
      held = null;
      said = true;
      producer.push(phrases);
    };
    /** The answer ended: a held "pass" with nothing after it was the pass. */
    const endProducing = (last: readonly string[]) => {
      produce(last);
      if (held !== null) {
        held = null;
        passed = true;
      }
    };
    // The answer outlives the turn that opened it (a deferred turn resumes
    // it), so it has its own stop for when it is dropped instead.
    const abandoned = new AbortController();
    // A stream is as long as its answer, so no bound on its whole length is
    // right: it is stopped when nothing has arrived for `stallMs`.
    const stalled = new AbortController();
    let stopWatch = () => {};
    const stillWriting = () => {
      stopWatch();
      stopWatch = afterMs(input.waits, input.stallMs, () => stalled.abort());
    };
    const turn = signal;
    signal = AbortSignal.any([turn, abandoned.signal, stalled.signal]);
    /** Settles once the answer was dispatched and its first text could arrive. */
    const opened = Promise.withResolvers<void>();
    let record: (() => Promise<void>) | null = null;
    let recorded: Promise<void> | null = null;
    /** Records the usage once; a refused record is asked again, alone. */
    const close = async () => {
      await ended;
      if (!record) return;
      recorded ??= record().catch((error: unknown) => {
        recorded = null;
        throw error;
      });
      await recorded;
    };
    // A point's one line is bought beside the speech's answer (BOTI-3,
    // BOTI-4); a restarted speech's rest is its continuation (BOTI-5).
    const request =
      to.kind === 'point-question' || to.kind === 'point-reply'
        ? ({ kind: 'language', line: 'point' } as const)
        : to.kind === 'continuation'
          ? ({ kind: 'language', line: 'continuation' } as const)
          : ({ kind: 'language' } as const);
    const ended = send(scope, token, request, signal, {
      buildProviderInput: (context) => ({
        model: context.model,
        messages: debaterPrompt(context, scope, input.nowMs(), to, heard),
        maxTokens:
          request.line === 'point'
            ? POINT_LINE_MAX_TOKENS
            : input.maxTokens[segmentType],
        temperature: 0.6,
        // Thinking comes before the first word: the least the model accepts.
        reasoning: input.reasoning,
        signal,
      }),
      call: (voice, request) => {
        stillWriting();
        return voice.completeStreamed(request, (text) => {
          stillWriting();
          produce(stream.push(text));
        });
      },
    })
      .then(({ finish, answer }) => {
        if (answer.ok) {
          const {
            promptTokens,
            completionTokens,
            finish: endedBy,
          } = answer.value;
          // An answer that ran into its token bound stopped mid-sentence:
          // that sentence is dropped, never said as if it were whole.
          endProducing(endedBy === 'length' ? stream.cut() : stream.end());
          record = () =>
            finish('received', {
              inputTokens: promptTokens,
              outputTokens: completionTokens,
              characters: 0,
            });
          return producer.end();
        }
        record = () => finish(answer.outcome, NO_USAGE);
        // The whole sentences already written are still said.
        endProducing(stream.cut());
        producer.cut(
          // A stall is the provider failing, not the claim's authority
          // changing: it reads as cancelled only because the watch stopped it.
          stalled.signal.aborted
            ? createAppError('INFRASTRUCTURE', 'Bot answer stalled')
            : answer.error,
        );
      })
      // Refused before dispatch (a full budget, a cancelled call): nothing was bought.
      .catch((error: unknown) => producer.cut(error))
      .finally(() => {
        stopWatch();
        opened.resolve();
      });
    // Recorded as soon as the stream ends, while the speech still plays, and
    // asked again by itself while it is refused: a turn that is cut never
    // reaches its own `close`, and a paid call must not stay unsettled.
    void ended.then(async () => {
      for (const pauseMs of [...SETTLE_AGAIN_AFTER_MS, null]) {
        if (
          await close().then(
            () => true,
            () => false,
          )
        )
          return;
        if (pauseMs !== null) await input.waits.sleep(pauseMs);
      }
    });
    void producer.source.at(0).then(() => opened.resolve());
    await opened.promise;
    const cut = producer.source.cutBy();
    // An answer that failed before its first phrase is a failed call, as ever.
    if (cut && producer.source.ready(0) === undefined) {
      await close();
      throw cut.error;
    }
    return {
      value: { phrases: producer.source, pass: passed },
      /**
       * An answer that ended with nothing to say, and is not a pass, is
       * still paid for: its usage settles before it fails the attempt.
       * Only a point's line reads its authority again (`verifyFor`).
       */
      settle: async () => {
        if (
          !passed &&
          producer.source.ended() &&
          producer.source.ready(0) === undefined
        ) {
          await close();
          throw createAppError('INFRASTRUCTURE', 'Empty bot phrase');
        }
        requireActive(signal);
        await verifyFor(scope, token, request);
      },
      close,
      abandon: () => abandoned.abort(),
    };
  };
  return {
    generate,
    synthesize: (
      scope: BotPublicationScope,
      token: string,
      phraseId: string,
      text: string,
      signal: AbortSignal,
      /** A point of information's line, voiced before its seat holds a floor (BOTI-4). */
      line?: 'point',
    ) => {
      if (
        !idSchema.safeParse(phraseId).success ||
        !text.trim() ||
        text.length > 4000
      )
        throw createAppError('VALIDATION');
      return dispatch(
        scope,
        token,
        line === undefined
          ? { kind: 'tts', characters: text.length }
          : { kind: 'tts', characters: text.length, line },
        signal,
        {
          buildProviderInput: (context) => ({
            request: {
              model: context.model,
              voice: context.profile.voice,
              text,
              signal,
            },
          }),
          call: async (voice, { request }) => {
            const audio = await voice.speakPcm(request);
            return {
              value: {
                scope,
                token,
                phraseId,
                text,
                pcm: audio.pcm,
                sampleRate: audio.sampleRate,
                channels: audio.channels,
              },
              usage: {
                inputTokens: 0,
                outputTokens: 0,
                characters: audio.characters,
              },
            };
          },
        },
      );
    },
  };
}
