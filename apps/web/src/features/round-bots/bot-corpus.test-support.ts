import { createAppError, createRefusal, isAppError } from '@daisy/errors';
import { virtualClock } from '@daisy/clock/testing';
import { refuseCapacity, refuseFinalSpeech } from '@daisy/db/testing';
import { createPhraseSource } from './phrase-source';
import { createBotPublisher, type BotSpeechJob } from './publication';
import { createBotSpeaker } from './speaker';
import { scope } from './bot-scope.test-support';
import type { SaidLine } from './rebuilt-duty';
import type { FloorView } from './model/floor-view';
import type { PointRules } from './model/point-part';
import { createSeatPoints } from './seat-points';

/**
 * The bot corpus (R4.3 net first): a scripted round drives the real speaker
 * wired to the real publisher, as `speaking.ts` wires them, on a virtual
 * clock, over stubs for everything outside the bot: the store, the native
 * track, the language answer and the voice. Every call across that edge is
 * logged with its virtual instant, so a rewrite of the inside must log the
 * same thing.
 */

/** A failure a stub can answer with. */
export type Fault =
  | 'lost'
  | 'conflict'
  | 'room-changed'
  | 'incident'
  | 'final'
  | 'capacity'
  | 'busy';
/** One stubbed call's answer: after `delayMs` of virtual time, it succeeds or fails. */
export type Reply = { readonly delayMs?: number; readonly fail?: Fault };
type Phrase = { readonly text: string; readonly ms: number };
/** One language answer: its phrases, produced `gapMs` apart, then an end or a cut. */
export type Answer = {
  readonly phrases: readonly Phrase[];
  readonly delayMs?: number;
  readonly gapMs?: number;
  readonly fail?: Fault;
  readonly cut?: boolean;
  /** The answer is a pass: no phrase, and no failure. */
  readonly pass?: true;
  readonly settle?: readonly Reply[];
};
type Store = {
  readonly begin?: readonly Reply[];
  readonly reveal?: readonly Reply[];
  readonly end?: readonly Reply[];
  /** Floor reads while a phrase plays, after the claim's own reads. */
  readonly floor?: readonly Reply[];
  readonly verify?: readonly Reply[];
  readonly join?: readonly Reply[];
  /** Each native track's close, in turn: it may take time or fail. */
  readonly leave?: readonly Reply[];
  /** Tracks, counted from 0, that report themselves unusable once joined. */
  readonly unusable?: readonly number[];
  /** Handoffs that fail, counted from 0 over the claim. */
  readonly failFrames?: readonly number[];
  /** The segment's due instant, in virtual ms. */
  readonly dueMs?: number;
};
export type SpeakerStep =
  | { readonly wake: true }
  | { readonly advance: number }
  | {
      readonly peer: 'speech-start' | 'barge-in' | 'sustained' | 'end-of-turn';
      readonly who?: string;
      /** The hearing reports the last turn's end again, as a replay. */
      readonly replay?: true;
      /** How long the ended turn's speech lasted; a turn's worth when absent. */
      readonly spokeForMs?: number;
      /** The ended turn left no words in the transcript: it was only a sound. */
      readonly wordless?: true;
    }
  | { readonly stop: true }
  /** The stored Round's points change, as the seat's next read will find them (BOTI-7). */
  | { readonly floor: FloorChange };
/** A change to the stored points, in virtual ms (the database clock is the virtual one, offset). */
type FloorChange = {
  readonly interjection?:
    | { readonly phase: 'none' }
    | {
        readonly phase: 'requested';
        readonly requests: readonly {
          readonly who: string;
          readonly atMs: number;
        }[];
      }
    | {
        readonly phase: 'speaking';
        readonly who: string;
        readonly atMs: number;
      };
  readonly commands?: readonly {
    readonly type: string;
    readonly atMs: number;
  }[];
  readonly points?: readonly {
    readonly who: string;
    readonly fromMs: number;
    readonly toMs: number | null;
  }[];
};
/** A seat's part in its speech's points (BOTI-7): its role and what its lines take. */
type CorpusPoints = {
  readonly role: 'owner' | 'opponent';
  /** The stored points when the claim starts. */
  readonly floor?: FloorChange;
  /** Each press's answer in turn. */
  readonly presses?: readonly Reply[];
  /** Each point line's preparation in turn: generated, trimmed and voiced. */
  readonly lines?: readonly Reply[];
};
export type PublisherStep =
  | { readonly advance: number }
  | { readonly start: true }
  | { readonly deadline: true }
  | {
      readonly publish: string;
      readonly ms: number;
      /** Absolute virtual stop, or the read deadline when absent. */
      readonly stopAtMs?: number;
      /** Aborts the publish this long after it was asked. */
      readonly abortAfterMs?: number;
      /** Asked with its signal already aborted. */
      readonly preAborted?: boolean;
      /** Goes on to the next step without waiting for this publish to end. */
      readonly detach?: boolean;
    }
  | { readonly writeAhead: string; readonly ms: number }
  | { readonly silence: true }
  | { readonly discard: true }
  | { readonly close: true }
  | { readonly query: true };
type Common = { readonly name: string; readonly store?: Store };
export type CorpusScript =
  | (Common & {
      readonly kind: 'speaker';
      readonly segment: 'speech' | 'cross_ex';
      readonly opensExchange?: boolean;
      /**
       * The segment's lines already stored when the claim starts, by `seat`
       * (the bot) or a peer: the claim is a restart (INTX-20).
       */
      readonly resumed?: readonly SaidLine[];
      /** The seat takes part in its speech's points (BOTI-7). */
      readonly points?: CorpusPoints;
      readonly answers?: readonly Answer[];
      /** Per phrase text, each synthesis call's answer in turn. */
      readonly voices?: Readonly<Record<string, readonly Reply[]>>;
      /** Per phrase text, each voice settlement's answer in turn. */
      readonly voiceSettles?: Readonly<Record<string, readonly Reply[]>>;
      readonly steps: readonly SpeakerStep[];
    })
  | (Common & {
      readonly kind: 'publisher';
      readonly steps: readonly PublisherStep[];
    });

const DB_BASE_MS = 1_800_000_000_000;
const dbInstant = (ms: number) => new Date(DB_BASE_MS + ms).toISOString();
const busyRefusals = new WeakSet<Error>();
const faultOf = (fault: Fault): Error => {
  switch (fault) {
    case 'lost':
      return new Error('lost reply');
    case 'conflict':
      return createAppError('CONFLICT');
    case 'room-changed':
      return createRefusal('CONFLICT', 'bot-room-changed');
    case 'incident':
      return createRefusal('CONFLICT', 'platform-incident');
    case 'final':
      return refuseFinalSpeech('final');
    case 'capacity':
      return refuseCapacity();
    case 'busy': {
      const refusal = createAppError(
        'CONFLICT',
        'Provider capacity unavailable',
      );
      busyRefusals.add(refusal);
      return refusal;
    }
  }
};
const describeError = (error: unknown) =>
  isAppError(error)
    ? `${error.code}${error.reason ? `/${error.reason}` : ''}`
    : 'Error';
const pcmOf = (ms: number) => new Int16Array(24 * ms).fill(1);

/** What a walk's properties read: the edge's calls as data. */
export type Fact = { readonly at: number } & FactBody;
type FactBody =
  | {
      readonly kind: 'publish';
      readonly phraseId: string;
      readonly text: string;
      readonly stopAtMs: number;
      /** Its audio in whole 10 ms frames. */
      readonly durationMs: number;
    }
  | {
      readonly kind: 'frame';
      readonly phraseId: string | null;
      readonly playsUntilMs: number;
    }
  | { readonly kind: 'begin'; readonly phraseId: string }
  /** A start the store granted. */
  | { readonly kind: 'authorized'; readonly phraseId: string }
  | { readonly kind: 'reveal'; readonly phraseId: string }
  | {
      readonly kind: 'end';
      readonly phraseId: string;
      readonly whole: boolean;
      readonly playedMs: number;
    }
  | { readonly kind: 'tts'; readonly text: string; readonly ok: boolean }
  | { readonly kind: 'generate'; readonly to: string; readonly ok: boolean }
  /** An answer said to its end: its usage is recorded. */
  | { readonly kind: 'delivered'; readonly to: string }
  | {
      readonly kind: 'peer';
      readonly peer: string;
      readonly event: 'speech-start' | 'barge-in' | 'sustained' | 'end-of-turn';
      /** An end the hearing reported again: it belongs to an earlier turn. */
      readonly replay: boolean;
    }
  | { readonly kind: 'close' | 'stop' | 'final' | 'join-asked' }
  /** A voice asked for, before its answer. */
  | { readonly kind: 'tts-asked'; readonly text: string };
type Note = (body: FactBody) => void;

/** Runs one script and returns its log, one line per call across the edge. */
export async function recordCorpus(script: CorpusScript): Promise<string> {
  return (await traceCorpus(script)).log;
}

/** Runs one script: its log, and the same calls as facts. */
export async function traceCorpus(script: CorpusScript): Promise<{
  readonly log: string;
  readonly facts: readonly Fact[];
  /** Waits still armed once the claim ended and every timer ran out. */
  readonly sleepers: number;
  /** The speaker's own timing trace, as `operation:milliseconds@instant`. */
  readonly traces: readonly string[];
}> {
  const clock: Clock = Object.assign(virtualClock(), { stubbed: 0 });
  const lines: Line[] = [];
  const facts: Fact[] = [];
  const traces: string[] = [];
  const note: Note = (body) => facts.push({ ...body, at: clock.nowMs() });
  let playing: string | null = null;
  const log = (text: string) => {
    lines.push({ at: clock.nowMs(), text });
  };
  const queues = new Map<string, readonly Reply[]>();
  const calls = new Map<string, number>();
  /** Takes the next scripted answer for `key`, waits it out, and fails if told to. */
  const reply = async (key: string, replies: readonly Reply[] | undefined) => {
    if (replies && !queues.has(key)) queues.set(key, replies);
    const call = calls.get(key) ?? 0;
    calls.set(key, call + 1);
    const answer = queues.get(key)?.[call] ?? {};
    if (answer.delayMs) await stubWait(clock, clock.sleep(answer.delayMs));
    if (answer.fail === 'final') note({ kind: 'final' });
    if (answer.fail) throw faultOf(answer.fail);
  };
  const store = script.store ?? {};
  const answered = async <T>(
    label: string,
    work: () => Promise<T>,
  ): Promise<T> => {
    try {
      const value = await work();
      return value;
    } catch (error) {
      log(`${label} -> ${describeError(error)}`);
      throw error;
    }
  };
  let ids = 0;
  let handoffs = 0;
  let playedUntil = 0;
  let joins = 0;
  const publisher = createBotPublisher({
    store: {
      verifyRoundBotPublication: () =>
        answered('verify', async () => {
          log('verify');
          await reply('verify', store.verify);
          return {
            segmentDueAt: dbInstant(store.dueMs ?? 60_000),
            now: dbInstant(clock.nowMs()),
          };
        }),
      watchRoundBotFloor: (_scope: unknown, _token: unknown, room: string) =>
        answered('floor', async () => {
          log(`floor ${room}`);
          await reply('floor', store.floor);
        }),
      beginRoundBotPhrase: (
        _scope: unknown,
        _token: unknown,
        phrase: {
          phraseId: string;
          durationMs: number;
          startsInMs: number;
          startsAt?: string;
        },
        room: string,
      ) =>
        answered('begin', async () => {
          note({ kind: 'begin', phraseId: phrase.phraseId });
          log(
            `begin ${phrase.phraseId} ${phrase.durationMs}ms in=${phrase.startsInMs} at=${phrase.startsAt ?? '-'} ${room}`,
          );
          await reply('begin', store.begin);
          note({ kind: 'authorized', phraseId: phrase.phraseId });
          return { duplicate: false };
        }),
      revealRoundBotPhrase: (
        _scope: unknown,
        _token: unknown,
        phrase: { phraseId: string },
        room: string,
        startedAt: string | undefined,
      ) =>
        answered('reveal', async () => {
          note({ kind: 'reveal', phraseId: phrase.phraseId });
          log(`reveal ${phrase.phraseId} ${room} at=${startedAt ?? '-'}`);
          await reply('reveal', store.reveal);
          return { revealed: true };
        }),
      endRoundBotPhrase: (
        _scope: unknown,
        _token: unknown,
        phraseId: string,
        end: { kind: string; spoken?: string; playedMs?: number },
      ) =>
        answered('end', async () => {
          log(
            `end ${phraseId} ${end.kind}${end.kind === 'cut' ? ` ${end.playedMs}ms "${end.spoken}"` : ''}`,
          );
          note({
            kind: 'end',
            phraseId,
            whole: end.kind === 'whole',
            playedMs: end.playedMs ?? 0,
          });
          await reply('end', store.end);
          return { changed: true };
        }),
    } as never,
    botToken: async () => {
      note({ kind: 'join-asked' });
      log('token');
      return { url: 'ws://media.test', token: 'grant', roomName: `room` };
    },
    connect: (async () => {
      const index = joins++;
      const track = `TR_${index}`;
      log(`join ${track}`);
      await reply('join', store.join);
      let closed = false;
      let closing: Promise<{ consumedSamples: number }> | undefined;
      const broken = store.unusable?.includes(index) ?? false;
      return {
        trackSid: track,
        usable: () => !closed && !broken,
        sentSamples: () => handoffs * 240,
        capture10ms: async () => {
          const frame = handoffs;
          handoffs += 1;
          if (store.failFrames?.includes(frame)) {
            log(`frame ${track} #${frame} failed`);
            throw new Error('native source failed');
          }
          const now = clock.nowMs();
          lines.push({ at: now, text: `frame ${track}`, frame: track });
          playedUntil = Math.max(playedUntil, now) + 10;
          note({ kind: 'frame', phraseId: playing, playsUntilMs: playedUntil });
        },
        queuedMs: () => Math.max(0, playedUntil - clock.nowMs()),
        clearQueue: () => {
          log(
            `clear ${track} queued=${Math.max(0, playedUntil - clock.nowMs())}`,
          );
          playedUntil = clock.nowMs();
        },
        // One close per track, shared by every caller, as the native one is.
        close: () =>
          (closing ??= (async () => {
            closed = true;
            log(`close ${track}`);
            await reply('leave', store.leave).catch((error: unknown) => {
              log(`close ${track} -> ${describeError(error)}`);
              throw error;
            });
            return { consumedSamples: 0 };
          })()),
      };
    }) as never,
    nextId: () => `id${++ids}`,
    monotonicNowMs: clock.nowMs,
    waitUntilMs: clock.waitUntilMs,
  });
  const opened = publisher({ scope: scopeOf(), token: 't' });
  const claim: Claim = {
    ...opened,
    publish: (job, signal, stopAtMs) => {
      note({
        kind: 'publish',
        phraseId: job.phraseId,
        text: job.text,
        stopAtMs,
        durationMs: Math.ceil(job.pcm.length / 240) * 10,
      });
      playing = job.phraseId;
      return opened.publish(job, signal, stopAtMs);
    },
    close: () => {
      note({ kind: 'close' });
      return opened.close();
    },
  };
  const left =
    script.kind === 'publisher'
      ? await runPublisher(script, claim, clock, log)
      : await runSpeaker(
          script,
          claim,
          clock,
          log,
          note,
          reply,
          () => `id${++ids}`,
          (operation, durationMs) =>
            traces.push(`${operation}:${durationMs}@${clock.nowMs()}`),
        );
  return {
    log: logText(lines),
    facts,
    sleepers: left,
    traces,
  };
}

type Line = {
  readonly at: number;
  readonly text: string;
  readonly frame?: string;
};
/** The publisher's side of the edge: the store, the token and the native track. */
const PUBLISHER =
  /^(?:(?:verify|token|join|begin|reveal|end|floor|clear|frame)\b|close TR_)/;
/**
 * What the script saw settle: a publish's outcome, the claim's close, a
 * deadline read, the speaker's stop. Two settling in one instant are
 * independent promises, so they are listed last, in text order.
 */
const SETTLED = /^(?:published|closed|deadline \d|stopped)\b/;
/**
 * The log as committed. Within one instant the speaker's calls come first,
 * then the publisher's calls, then the frames handed over, each in its own
 * order, then what the script saw settle: which of two independent calls in the same instant ran first is a
 * matter of promise turns, not of behaviour, and no one on the wire can
 * tell. What must come first is a walk property instead (a phrase's audio
 * only after its start was granted). Consecutive frames are one line.
 */
function logText(lines: readonly Line[]): string {
  const rank = (line: Line) =>
    SETTLED.test(line.text)
      ? 3
      : line.frame !== undefined
        ? 2
        : PUBLISHER.test(line.text)
          ? 1
          : 0;
  const ordered = lines
    .map((line, index) => ({ line, index }))
    .sort(
      (a, b) =>
        a.line.at - b.line.at ||
        rank(a.line) - rank(b.line) ||
        (rank(a.line) === 3 ? a.line.text.localeCompare(b.line.text) : 0) ||
        a.index - b.index,
    )
    .map(({ line }) => line);
  // A burst is one instant's frames; a paced run is one frame every 10 ms.
  type Burst = { track: string; at: number; count: number };
  type Run = { track: string; from: number; to: number; count: number };
  const out: string[] = [];
  const pending: (Burst | Run)[] = [];
  const flush = () => {
    for (const entry of pending.splice(0))
      out.push(
        'at' in entry
          ? `${entry.at} frames ${entry.track} x${entry.count}`
          : `${entry.from}..${entry.to} frames ${entry.track} x${entry.count} every 10ms`,
      );
  };
  for (const line of ordered) {
    const last = pending.at(-1);
    if (line.frame === undefined) {
      flush();
      out.push(`${line.at} ${line.text}`);
    } else if (last?.track !== line.frame) {
      flush();
      pending.push({ track: line.frame, at: line.at, count: 1 });
    } else if ('at' in last && last.at === line.at) last.count += 1;
    else if ('at' in last && last.count === 1 && last.at + 10 === line.at)
      pending[pending.length - 1] = {
        track: line.frame,
        from: last.at,
        to: line.at,
        count: 2,
      };
    else if (!('at' in last) && last.to + 10 === line.at) {
      last.count += 1;
      last.to = line.at;
    } else pending.push({ track: line.frame, at: line.at, count: 1 });
  }
  flush();
  return `${out.join('\n')}\n`;
}

/** How long after a brief sound's turn ends capture's line for it lands, and its account of no words. */
const HEARD_AFTER_MS = 600;
const NO_WORDS_AFTER_MS = 900;
type Claim = ReturnType<ReturnType<typeof createBotPublisher>>;
/** The virtual clock, counting the waits the stubs and the script arm: not the bot's. */
type Clock = ReturnType<typeof virtualClock> & { stubbed: number };
const stubWait = async (clock: Clock, wait: Promise<void>) => {
  clock.stubbed += 1;
  try {
    await wait;
  } finally {
    clock.stubbed -= 1;
  }
};
type Log = (line: string) => void;
const scopeOf = (): BotSpeechJob['scope'] => scope;
const jobOf = (phraseId: string, text: string, ms: number): BotSpeechJob => ({
  scope: scopeOf(),
  token: 't',
  phraseId,
  text,
  pcm: pcmOf(ms),
  sampleRate: 24000,
  channels: 1,
});
const WORDS = 'one two three four five six seven eight nine ten';
/** Ends the claim, logging that it closed (when asked to) or why it could not. */
const closeClaim = (claim: Claim, clock: Clock, log: Log, logged: boolean) =>
  clock.run(
    claim.close().then(
      () => (logged ? log('closed') : undefined),
      (error: unknown) => log(`closed -> ${describeError(error)}`),
    ),
  );
/** Long enough for every wait the bot can arm to come due. */
const DRAIN_MS = 30_000;

async function runPublisher(
  script: Extract<CorpusScript, { kind: 'publisher' }>,
  claim: Claim,
  clock: Clock,
  log: Log,
) {
  const seen = new Set<string>();
  const pending: Promise<unknown>[] = [];
  let deadline = Infinity;
  for (const step of script.steps) {
    if ('advance' in step) await clock.advance(step.advance);
    else if ('start' in step) claim.start();
    else if ('deadline' in step) {
      deadline = await clock.run(claim.deadline());
      log(`deadline ${deadline}`);
    } else if ('publish' in step) {
      seen.add(step.publish);
      const stop = new AbortController();
      const asked = clock.nowMs();
      if (step.preAborted) stop.abort();
      if (step.abortAfterMs !== undefined) {
        const at = asked + step.abortAfterMs;
        void stubWait(clock, clock.waitUntilMs(at)).then(() => {
          log(`abort ${step.publish}`);
          stop.abort();
        });
      }
      const outcome = claim
        .publish(
          jobOf(step.publish, WORDS, step.ms),
          stop.signal,
          step.stopAtMs ?? deadline,
        )
        .then(
          (result) =>
            log(
              `published ${step.publish} complete=${result.complete} ended=${result.segmentEnded}`,
            ),
          (error: unknown) =>
            log(`published ${step.publish} -> ${describeError(error)}`),
        );
      pending.push(outcome);
      if (step.detach) await clock.advance(0);
      else await clock.run(outcome);
    } else if ('writeAhead' in step) {
      seen.add(step.writeAhead);
      claim.writeAhead(jobOf(step.writeAhead, WORDS, step.ms));
    } else if ('silence' in step) claim.silence();
    else if ('discard' in step) claim.discard();
    else if ('close' in step) await closeClaim(claim, clock, log, true);
    else
      log(
        `query audible=${claim.audible()} ${[...seen]
          .map(
            (id) =>
              `${id}:${claim.lineClosed(id) ? 'closed' : 'open'}${claim.tailCut(id) === null ? '' : '/tail-cut'}`,
          )
          .join(' ')}`,
      );
  }
  await clock.run(Promise.all(pending));
  await closeClaim(claim, clock, log, false);
  const left = clock.sleepers() - clock.stubbed;
  await clock.advance(DRAIN_MS);
  return left;
}

async function runSpeaker(
  script: Extract<CorpusScript, { kind: 'speaker' }>,
  claim: Claim,
  clock: Clock,
  log: Log,
  note: Note,
  reply: (key: string, replies: readonly Reply[] | undefined) => Promise<void>,
  nextId: () => string,
  observed: (operation: string, durationMs: number) => void,
) {
  let bought = 0;
  let spokeUntilMs = 0;
  const points = script.points
    ? corpusPoints(
        script.points,
        (script.resumed ?? []).flatMap((line) =>
          line.participantId === scope.roundParticipantId
            ? [line.endedAtMs]
            : [],
        ),
        claim,
        clock,
        log,
        reply,
        nextId,
      )
    : null;
  /** The ended turns, by the instant their peer last spoke, that held no words. */
  const wordless = new Set<number>();
  /** When capture's account of each brief sound lands, once it was first asked for. */
  const accounted = new Map<number, number>();
  const speaker = createBotSpeaker({
    ...(points && script.points?.role === 'owner'
      ? { points: points.seat }
      : {}),
    claim: {
      scope: scopeOf(),
      token: 't',
      segmentType: script.segment,
      opensExchange: script.opensExchange ?? true,
    },
    resumed: {
      self: scope.roundParticipantId,
      peers: [
        ...new Set(
          (script.resumed ?? [])
            .map((line) => line.participantId)
            .filter((seat) => seat !== scope.roundParticipantId),
        ),
      ],
      lines: script.resumed ?? [],
    },
    generate: async (_scope, _token, signal, to) => {
      const answer = script.answers?.[bought] ?? script.answers?.at(-1);
      bought += 1;
      const turn =
        to.kind === 'peer-turn'
          ? `${to.peer}@${to.spokeUntilMs}`
          : to.kind === 'unanswered' && to.again
            ? 'unanswered-again'
            : to.kind;
      log(
        `generate ${to.kind}${to.kind === 'peer-turn' ? ` ${to.peer}@${to.spokeUntilMs}` : ''}${to.kind === 'unanswered' && to.again ? ' again' : ''}`,
      );
      if (answer?.delayMs)
        await stubWait(clock, clock.sleep(answer.delayMs, signal));
      // A provider call stopped by the turn's abort answers nothing, as live.
      if (signal.aborted) {
        log('generate -> stopped');
        throw createAppError('CONFLICT', 'aborted');
      }
      note({ kind: 'generate', to: turn, ok: !answer?.fail });
      if (answer?.fail) {
        log(`generate -> ${answer.fail}`);
        throw faultOf(answer.fail);
      }
      const producer = createPhraseSource();
      const call = bought;
      const phrases = answer?.phrases ?? [];
      void (async () => {
        for (const [index, phrase] of phrases.entries()) {
          if (index > 0 && answer?.gapMs)
            await stubWait(clock, clock.sleep(answer.gapMs));
          producer.push([phrase.text]);
        }
        if (answer?.cut) producer.cut(faultOf('lost'));
        else producer.end();
      })();
      await producer.source.at(0);
      return {
        value: { phrases: producer.source, pass: answer?.pass ?? false },
        settle: async () => {
          log(`settle answer ${call}`);
          await reply(`settle:${call}`, answer?.settle).catch((error) => {
            log(`settle answer ${call} -> ${describeError(error)}`);
            throw error;
          });
        },
        close: async () => {
          log(`close answer ${call}`);
          note({ kind: 'delivered', to: turn });
        },
        abandon: () => {
          log(`abandon answer ${call}`);
        },
      };
    },
    heard: async ({ peer, spokeUntilMs: until, brief }, signal) => {
      const words = wordless.has(until) ? 'unheard' : 'heard';
      // A turn's worth of speech logs as it always did.
      log(
        `heard ${peer}@${until}${brief ? ' brief' : ''}${words === 'unheard' ? ' -> unheard' : ''}`,
      );
      if (!brief) return words;
      // Capture takes a moment over a brief sound: its line lands sooner
      // than its account of a sound that held no words. Asked again later,
      // the answer is already there.
      const landsAt =
        accounted.get(until) ??
        clock.nowMs() +
          (words === 'heard' ? HEARD_AFTER_MS : NO_WORDS_AFTER_MS);
      accounted.set(until, landsAt);
      if (landsAt > clock.nowMs())
        await stubWait(clock, clock.sleep(landsAt - clock.nowMs(), signal));
      return words;
    },
    waits: clock,
    synthesize: async (_scope, _token, phraseId, text, signal) => {
      log(`tts "${text}"`);
      note({ kind: 'tts-asked', text });
      const ms =
        script.answers
          ?.flatMap((answer) => answer.phrases)
          .find((phrase) => phrase.text === text)?.ms ?? 200;
      await reply(`tts:${text}`, script.voices?.[text]).catch((error) => {
        log(`tts "${text}" -> ${describeError(error)}`);
        note({ kind: 'tts', text, ok: false });
        throw error;
      });
      note({ kind: 'tts', text, ok: !signal.aborted });
      if (signal.aborted) throw createAppError('CONFLICT', 'aborted');
      return {
        value: jobOf(phraseId, text, ms),
        settle: async () => {
          log(`settle tts "${text}"`);
          await reply(`settle-tts:${text}`, script.voiceSettles?.[text]).catch(
            (error) => {
              log(`settle tts "${text}" -> ${describeError(error)}`);
              throw error;
            },
          );
        },
      };
    },
    publication: claim,
    nextId,
    maxAttempts: 2,
    busy: (error) => error instanceof Error && busyRefusals.has(error),
    failed: (error, stage) => {
      log(`failed ${stage} ${describeError(error)}`);
    },
    observed,
  });
  points?.seat.start();
  for (const step of script.steps) {
    if ('floor' in step) points?.change(step.floor);
    else if ('wake' in step) speaker.wake();
    else if ('advance' in step) await clock.advance(step.advance);
    else if ('stop' in step) {
      note({ kind: 'stop' });
      await clock.run(speaker.stop());
      log('stopped');
    } else {
      const peer = step.who ?? 'peer';
      log(`peer ${step.peer} ${peer}${step.replay ? ' again' : ''}`);
      note({ kind: 'peer', peer, event: step.peer, replay: !!step.replay });
      if (step.peer !== 'end-of-turn') speaker.peer({ kind: step.peer, peer });
      else {
        if (!step.replay) spokeUntilMs += 1000;
        if (step.wordless) wordless.add(spokeUntilMs);
        const spokeForMs = step.spokeForMs ?? 800;
        speaker.peer({
          kind: step.peer,
          peer,
          spokeUntilMs,
          spokeForMs,
          // As the hearing ends a turn: sooner after a brief sound.
          silentForMs: spokeForMs < 700 ? 500 : 900,
        });
      }
    }
    await clock.settle();
  }
  note({ kind: 'stop' });
  await clock.run(speaker.stop());
  if (points) await clock.run(points.seat.stop());
  await closeClaim(claim, clock, log, false);
  const left = clock.sleepers() - clock.stubbed;
  await clock.advance(DRAIN_MS);
  return left;
}

/** The corpus's speech: 60 s, due at 60 s, taking points from 10 s to 50 s. */
const POINT_SPEECH = { durationMs: 60_000, dueAtMs: 60_000 };
const POINT_POLICY = {
  maxDurationMs: 5_000,
  protectedStartMs: 10_000,
  protectedEndMs: 10_000,
  requestLapseMs: 5_000,
};
/**
 * The seat's points over a stub store (BOTI-7): the stored Round is what
 * the script last set, read on the seat's cadence against the database
 * clock (the virtual one, offset as the publisher's is); each press and each
 * line prepared is logged with its virtual instant.
 */
function corpusPoints(
  points: CorpusPoints,
  ownLinesEndedAtMs: readonly number[],
  claim: Claim,
  clock: Clock,
  log: Log,
  reply: (key: string, replies: readonly Reply[] | undefined) => Promise<void>,
  nextId: () => string,
) {
  const db = (ms: number) => DB_BASE_MS + ms;
  let version = 1;
  let stored: Omit<FloorView, 'nowMs'> = {
    version,
    segment: {
      durationMs: POINT_SPEECH.durationMs,
      dueAtMs: db(POINT_SPEECH.dueAtMs),
    },
    interjection: { phase: 'none' },
    cooldowns: [],
    commands: [],
    points: [],
  };
  const change = (to: FloorChange) => {
    version += 1;
    const { interjection } = to;
    stored = {
      ...stored,
      version,
      ...(interjection === undefined
        ? {}
        : {
            interjection:
              interjection.phase === 'none'
                ? { phase: 'none' }
                : interjection.phase === 'requested'
                  ? {
                      phase: 'requested',
                      requests: interjection.requests.map((one) => ({
                        participantId: one.who,
                        requestedAtMs: db(one.atMs),
                      })),
                    }
                  : {
                      phase: 'speaking',
                      holderParticipantId: interjection.who,
                      grantedAtMs: db(interjection.atMs),
                      point: true,
                    },
          }),
      ...(to.commands === undefined
        ? {}
        : {
            commands: to.commands.map((one) => ({
              type: one.type,
              atMs: db(one.atMs),
            })),
          }),
      ...(to.points === undefined
        ? {}
        : {
            points: to.points.map((one) => ({
              participantId: one.who,
              startedAtMs: db(one.fromMs),
              endedAtMs: one.toMs === null ? null : db(one.toMs),
            })),
          }),
    };
  };
  if (points.floor) change(points.floor);
  const self = scope.roundParticipantId;
  const rules: PointRules = {
    roundId: scope.roundId,
    sequence: 1,
    self,
    role: points.role,
    allies: [],
    seatOrder: ['speaker', self, 'peer'],
    policy: POINT_POLICY,
    speechMs: POINT_SPEECH.durationMs,
    ownLinesEndedAtMs,
  };
  let lines = 0;
  const seat = createSeatPoints({
    rules,
    readFloor: async () => ({ ...stored, nowMs: db(clock.nowMs()) }),
    press: async (envelope) => {
      const { command } = envelope;
      log(
        `press ${command.type}${command.type === 'grant_floor' ? ` ${command.requesterParticipantId}` : ''} v${envelope.expectedVersion}`,
      );
      await reply('press', points.presses).catch((error: unknown) => {
        log(`press ${command.type} -> ${describeError(error)}`);
        throw error;
      });
    },
    prepareLine: async (line) => {
      const call = lines++;
      log(`prepare ${line.kind}`);
      await reply('line', points.lines);
      const text =
        line.kind === 'point-question' ? 'Is that not so?' : 'It is.';
      log(`prepared ${line.kind} #${call}`);
      return jobOf(nextId(), text, 600);
    },
    thanks: async () => jobOf(nextId(), 'Thank you.', 300),
    ask: (job, signal, stopAtMs) => {
      log(`ask "${job.text}" until ${stopAtMs}`);
      return claim.publish(job, signal, stopAtMs);
    },
    audible: claim.audible,
    maxDurationMs: POINT_POLICY.maxDurationMs,
    nextId,
    waits: clock,
    pollMs: 250,
    failed: (error, stage) =>
      log(`failed points.${stage} ${describeError(error)}`),
  });
  return {
    seat,
    change: (to: FloorChange) => {
      log(`floor ${to.interjection?.phase ?? 'unchanged'}`);
      change(to);
    },
  };
}
