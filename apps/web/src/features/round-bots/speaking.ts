import type { RoundWorkerStore } from '@daisy/db/stores/round-workers';
import type { RoundStore } from '@daisy/db/stores/rounds';
import type { OpenRouter } from '@daisy/ai-voice';
import { deadlineSignal, type Waits } from '@daisy/clock';
import { repeatEvery } from '@daisy/worker';
import { createAudioPublication } from '@daisy/media/audio';
import { createAudioSubscription } from '@daisy/media/subscription';
import type { BotPublicationScope } from '@daisy/db/bot-publication';
import type { ProviderCall } from '../../server/provider-budget';
import { createBotGeneration } from './generation';
import { createBotListening } from './listening';
import { createPeerLineWait } from './peer-line';
import { createBotPublisher } from './publication';
import { createBotSeat } from './seat';
import { createBotSpeaker } from './speaker';
import { createSeatPoints } from './seat-points';
import { pointRulesOf } from './point-rules';
import {
  oneSentence,
  pointLineWords,
  THANKS,
  type PointLine,
} from './model/point-line';
import type {
  RoundCommandEnvelope,
  RoundCommandPrincipal,
} from '@daisy/protocol/round-command';
type Claim = Awaited<ReturnType<RoundWorkerStore['claimRoundBotWorker']>>;
const ACTIVITY_POLL_MS = 50;
const MAX_TOKENS = 2000;
const MAX_ATTEMPTS = 2;
/** How often a seat in a Round that takes bot points reads its speech's points. */
const POINTS_POLL_MS = 250;
/** Wraps each owned claim's receipts with its scoped speaker; receipts never await speech. */
export function createSpeakingBotControl(input: {
  readonly store: Pick<
    RoundWorkerStore,
    | 'beginRoundBotGeneration'
    | 'finishRoundBotGeneration'
    | 'verifyRoundBotPublication'
    | 'beginRoundBotPhrase'
    | 'endRoundBotPhrase'
    | 'revealRoundBotPhrase'
    | 'watchRoundBotFloor'
    | 'readRoundBotPeerLine'
    | 'readRoundBotFloor'
  > &
    Pick<RoundStore, 'databaseNow'>;
  readonly voice: () => Pick<OpenRouter, 'completeStreamed' | 'speakPcm'>;
  readonly withProvider: ProviderCall;
  /** Whether a refusal is `withProvider`'s own budget being full. */
  readonly providerBusy: (error: unknown) => boolean;
  readonly botToken: (
    scope: BotPublicationScope,
    token: string,
  ) => Promise<{
    readonly url: string;
    readonly token: string;
    readonly roomName: string;
  }>;
  /** The bot seat's own listen-only grant for cross-examination (ISSUE-764). */
  readonly listenToken: Parameters<typeof createBotListening>[0]['listenToken'];
  readonly readPeers: Parameters<typeof createBotListening>[0]['readPeers'];
  /**
   * Monotonic time for every seat's timed work: the hearing poll, a
   * speaker's self-wakes, stall watches, call bounds and paced publication.
   */
  readonly waits: Waits;
  /**
   * The shared Round command path (round-runtime's `command`), injected at
   * composition: a seat presses its interjection commands through it as its
   * own scoped agent principal (BOTI-1).
   */
  readonly roundCommand: (
    principal: RoundCommandPrincipal,
    roundId: string,
    envelope: RoundCommandEnvelope,
  ) => Promise<unknown>;
  readonly nextId: () => string;
  readonly nowMs: () => number;
  readonly callTimeoutMs: number;
  /** The language calls' reasoning effort (ISSUE-1460). */
  readonly reasoning: Parameters<typeof createBotGeneration>[0]['reasoning'];
  readonly failed: (error: unknown, stage: string) => void;
  /** The seat's own hearing's unexpected join failures (ISSUE-764). */
  readonly hearingFailed: (error: unknown) => void;
  /** The hearing's trace: operation names, durations and error codes only. */
  readonly hearingObserved: Parameters<
    typeof createBotListening
  >[0]['observed'];
}) {
  const generation = createBotGeneration({
    store: input.store,
    voice: input.voice,
    withProvider: input.withProvider,
    nowMs: input.nowMs,
    waits: input.waits,
    stallMs: input.callTimeoutMs,
    maxTokens: MAX_TOKENS,
    reasoning: input.reasoning,
  });
  const publisher = createBotPublisher({
    store: input.store,
    botToken: input.botToken,
    connect: createAudioPublication,
    nextId: input.nextId,
    monotonicNowMs: input.waits.nowMs,
    waitUntilMs: input.waits.waitUntilMs,
  });
  /**
   * A synthesis bound: it aborts `callTimeoutMs` from now, or with the turn.
   * It is left to run out rather than cleared, since the answer's settlement
   * still reads it after the call resolves.
   */
  const bounded = (signal: AbortSignal) =>
    deadlineSignal(input.waits, input.callTimeoutMs, signal).signal;
  /** Says one point line: generated, trimmed to one sentence and voiced, both settled. */
  const pointLine = async (
    claim: Claim,
    line: PointLine,
    signal: AbortSignal,
  ) => {
    const answer = await generation.generate(
      claim.scope,
      claim.token,
      signal,
      line,
    );
    let text: string | null;
    try {
      text =
        answer.value.phrases.ready(0) ?? (await answer.value.phrases.at(0));
    } finally {
      // One sentence is all a point says: the rest is never written.
      answer.abandon();
    }
    await answer.settle();
    await answer.close();
    const said =
      text === null ? null : oneSentence(text, pointLineWords[line.kind]);
    return said === null ? null : voiced(claim, said, signal);
  };
  /** A point's line voiced, under the point's own window, not the floor's. */
  const voiced = async (claim: Claim, text: string, signal: AbortSignal) => {
    const voice = await generation.synthesize(
      claim.scope,
      claim.token,
      input.nextId(),
      text,
      bounded(signal),
      'point',
    );
    await voice.settle();
    return voice.value;
  };
  /**
   * The seat's points of information, only where its Round's frozen fact
   * says bots take points and it owns or may offer in this speech.
   */
  const seatPoints = (
    claim: Claim,
    publication: ReturnType<typeof publisher>,
    playing: () => boolean,
  ) => {
    const rules = pointRulesOf(claim);
    const point = claim.record.point;
    if (rules === null || point === null) return null;
    const { scope, token } = claim;
    const heard = createPeerLineWait({
      claim,
      readPeerLine: input.store.readRoundBotPeerLine,
      sleep: input.waits.sleep,
      monotonicNowMs: input.waits.nowMs,
      observed: input.hearingObserved,
    });
    const hearHolder = holderHearing(
      claim,
      playing,
      point.policy.maxDurationMs,
    );
    const seat = createSeatPoints({
      rules,
      readFloor: () => input.store.readRoundBotFloor(scope, token, point.owner),
      press: (envelope) =>
        input.roundCommand(
          {
            kind: 'agent',
            serviceId: scope.serviceId,
            agentRunId: scope.agentRunId,
            roundId: scope.roundId,
            participantId: scope.roundParticipantId,
          },
          scope.roundId,
          envelope,
        ),
      prepareLine: async (line, signal) => {
        if (line.kind === 'point-reply') {
          // The reply answers the holder's words: heard to their end, then in the transcript.
          const spokeUntilMs = await hearHolder(line.holder, signal);
          if (spokeUntilMs !== null)
            await heard(line.holder, spokeUntilMs, signal);
        }
        return pointLine(claim, line, signal);
      },
      thanks: (signal) => voiced(claim, THANKS, signal),
      ask: (job, signal, stopAtMs) =>
        publication.publish(job, signal, stopAtMs),
      audible: publication.audible,
      maxDurationMs: point.policy.maxDurationMs,
      nextId: input.nextId,
      waits: input.waits,
      pollMs: POINTS_POLL_MS,
      failed: (error, stage) => input.failed(error, `points.${stage}`),
    });
    return { rules, seat };
  };
  /**
   * Hears a point's holder only while the reply waits for them (BOTI-3):
   * resolves with the instant their first turn ended, or null after the
   * point's maximum or once stopped. The hearing closes either way.
   */
  const holderHearing =
    (claim: Claim, playing: () => boolean, maxDurationMs: number) =>
    (holder: string, signal: AbortSignal) =>
      new Promise<number | null>((resolve) => {
        const ended = new AbortController();
        const settle = (spokeUntilMs: number | null) => {
          if (ended.signal.aborted) return;
          ended.abort();
          resolve(spokeUntilMs);
        };
        const feed = createBotListening({
          claim: { ...claim, peerParticipantIds: [holder] },
          listenToken: input.listenToken,
          readPeers: input.readPeers,
          subscribe: createAudioSubscription,
          databaseNow: input.store.databaseNow,
          waits: input.waits,
          playing,
          onEvent: (event) => {
            if (event.kind === 'end-of-turn') settle(event.spokeUntilMs);
          },
          failed: input.hearingFailed,
          observed: input.hearingObserved,
        });
        const poller = repeatEvery({
          waits: input.waits,
          everyMs: ACTIVITY_POLL_MS,
          run: () => feed.poll(),
          failed: input.hearingFailed,
        });
        ended.signal.addEventListener(
          'abort',
          () => void poller.stop().then(() => feed.close()),
          { once: true },
        );
        signal.addEventListener('abort', () => settle(null), { once: true });
        void input.waits
          .sleep(maxDurationMs, ended.signal)
          .then(() => settle(null));
        try {
          feed.start();
        } catch (error) {
          input.hearingFailed(error);
          settle(null);
        }
      });
  return (
    claim: Claim,
    receipts: { readonly pulse: () => Promise<unknown> },
  ) => {
    const publication = publisher(claim);
    const crossEx = claim.segmentType === 'cross_ex';
    const points = seatPoints(claim, publication, () => speaker.playing());
    const speaker = createBotSpeaker({
      ...(points?.rules.role === 'owner' ? { points: points.seat } : {}),
      claim,
      resumed: {
        self: claim.scope.roundParticipantId,
        peers: claim.peerParticipantIds,
        lines: claim.record.lines,
      },
      generate: (scope, token, signal, to) =>
        // A streamed answer is bounded by its own stall watch, not by one
        // deadline for its whole length.
        generation.generate(scope, token, signal, to),
      // Only a cross-examination answer has a peer's words to wait for.
      heard: crossEx
        ? createPeerLineWait({
            claim,
            readPeerLine: input.store.readRoundBotPeerLine,
            sleep: input.waits.sleep,
            monotonicNowMs: input.waits.nowMs,
            observed: input.hearingObserved,
          })
        : async () => undefined,
      waits: input.waits,
      synthesize: (scope, token, phraseId, text, signal) =>
        generation.synthesize(scope, token, phraseId, text, bounded(signal)),
      publication,
      nextId: input.nextId,
      maxAttempts: MAX_ATTEMPTS,
      busy: input.providerBusy,
      failed: input.failed,
    });
    const feed = crossEx
      ? createBotListening({
          claim,
          listenToken: input.listenToken,
          readPeers: input.readPeers,
          subscribe: createAudioSubscription,
          databaseNow: input.store.databaseNow,
          waits: input.waits,
          playing: speaker.playing,
          onEvent: (event) =>
            speaker.peer(
              event.kind === 'end-of-turn'
                ? {
                    kind: event.kind,
                    peer: event.roundParticipantId,
                    spokeUntilMs: event.spokeUntilMs,
                    spokeForMs: event.spokeForMs,
                  }
                : { kind: event.kind, peer: event.roundParticipantId },
            ),
          failed: input.hearingFailed,
          observed: input.hearingObserved,
        })
      : null;
    return createBotSeat({
      control: receipts,
      speaker,
      publication,
      feed,
      points: points?.seat ?? null,
      pollMs: ACTIVITY_POLL_MS,
      waits: input.waits,
      failed: input.failed,
    });
  };
}
