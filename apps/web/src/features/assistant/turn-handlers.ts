import type { Clock, IdGenerator, Waits } from '@daisy/clock';
import type { AssistantPolicy } from '@daisy/config';
import { createAppError } from '@daisy/errors';
import type { Logger } from '@daisy/logger';
import {
  assistantPlaceSchema,
  assistantTurnRequestSchema,
  type AssistantPlace,
} from '@daisy/protocol/assistant-turn';
import {
  runMemberRoute,
  type BudgetedMemberBoundary,
} from '../auth/member-boundary';
import { parseValidated, readJson } from '../../server/http';
import type { ConversationStore } from './conversation/conversation-store';
import { conversationView } from './conversation/conversation-view';
import type { Model } from './model/model';
import { profiles } from './profiles/profile';
import { systemPrompt } from './prompt/system-prompt';
import { tools } from './tools/registry';
import type { ToolPorts } from './tools/ports';
import { roundFactsText } from './tools/reading/read-round';
import { runTurn } from './turn/run-turn';
import { TURN_STREAM_TYPE, turnStream } from './turn-stream';

/** A turn's request: a message of 8,000 characters and a few ids, as JSON. */
const MAX_BODY_BYTES = 64_000;
/** How often a silent turn says it is still working: well inside the gate's 120 s read timeout. */
const HEARTBEAT_MS = 15_000;
/** How long past its deadline a turn's claim is held, so a dead turn frees its conversation. */
const CLAIM_MARGIN_SECONDS = 30;

type Dependencies = BudgetedMemberBoundary & {
  /** Absent when the Assistant is not configured: every route then answers as if it were not there. */
  readonly policy: AssistantPolicy | undefined;
  /** Whether the Assistant's release flag is open for this account. */
  readonly released: (userId: string) => Promise<boolean>;
  readonly store: ConversationStore;
  /** The model for a place, built from that place's policy. */
  readonly modelFor: (place: AssistantPlace['kind']) => Model;
  /** The ports tools reach; `web` is dropped where the place has none. */
  readonly ports: ToolPorts;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly waits: Waits;
};

type Caller = { readonly userId: string; readonly actorId: string };

/**
 * The Assistant's routes. Gate order is ADR 0020's: same origin, principal,
 * authorization (only an admitted member passes), rate limit, then the
 * feature's own gates: it is configured, its release flag is open for this
 * account, and a Round's conversation belongs to someone who may read that
 * Round. What a member writes and what the Assistant answers never reach a
 * log line: a turn logs how it ended, how long it took and how many steps
 * and tool calls it made.
 */
export function createTurnHandlers(d: Dependencies) {
  /** The policy and, in a Round, its facts; refuses anyone the Assistant is not for. */
  const admit = async (caller: Caller, place: AssistantPlace) => {
    if (!d.policy || !(await d.released(caller.userId)))
      throw createAppError('NOT_FOUND');
    if (place.kind === 'prep') return { policy: d.policy, round: null };
    const facts = await d.ports.round.facts(caller, place.roundId);
    if (!facts) throw createAppError('NOT_FOUND');
    return { policy: d.policy, round: roundFactsText(place.roundId, facts) };
  };

  return {
    /** POST /api/assistant/turns: starts a turn and streams its events. */
    turn: (request: Request) =>
      runMemberRoute(
        d,
        request,
        {
          name: 'assistant.turn',
          readOnly: false,
          bucket: 'assistant:turn',
          rule: { windowSeconds: 86_400, max: d.policy?.turnsPerDay ?? 1 },
          beforeBudget: () => {
            if (!d.policy) throw createAppError('NOT_FOUND');
          },
        },
        async (caller, { logger }) => {
          const { place, input } = parseValidated(
            assistantTurnRequestSchema,
            await readJson(request, MAX_BODY_BYTES),
          );
          const { policy, round } = await admit(caller, place);
          const key = { actorId: caller.actorId, place };
          if (input.kind === 'reset') {
            await d.store.clear(key);
            return Response.json({});
          }
          const limits = policy[place.kind];
          const claimed = await d.store.claim(
            key,
            Math.ceil(limits.deadlineMs / 1_000) + CLAIM_MARGIN_SECONDS,
          );
          if (!claimed)
            throw createAppError('CONFLICT', 'A turn is already running');
          const profile = profiles[place.kind];
          const body = turnStream(async (emit, gone) => {
            const startedMs = d.waits.nowMs();
            const told = { steps: 0, toolCalls: 0, reason: 'failed' };
            try {
              await runTurn(
                {
                  model: counted(d.modelFor(place.kind), told),
                  tools: profile.tools.map((name) => tools[name]),
                  ports:
                    limits.externalCalls > 0
                      ? d.ports
                      : { ...d.ports, web: null },
                  limits: { ...limits, heartbeatMs: HEARTBEAT_MS },
                  system: systemPrompt({ profile, now: d.clock.now(), round }),
                  principal: caller,
                  place,
                  openDocumentIds: input.openDocumentIds,
                  clock: d.clock,
                  ids: d.ids,
                  waits: d.waits,
                  signal: AbortSignal.any([request.signal, gone]),
                  emit: (event) => {
                    if (event.type === 'tool-started') told.toolCalls += 1;
                    if (event.type === 'turn-ended') told.reason = event.reason;
                    emit(event);
                  },
                  save: (conversation) => d.store.save(key, conversation),
                },
                await d.store.load(key),
                input,
              );
            } finally {
              await d.store.release(key).catch(() => undefined);
              logTurn(logger, told, d.waits.nowMs() - startedMs);
            }
          });
          return new Response(body, {
            headers: {
              'content-type': TURN_STREAM_TYPE,
              // The gate must pass each line on as it is written.
              'x-accel-buffering': 'no',
            },
          });
        },
      ),

    /** GET /api/assistant/conversation?place=…: what was said, for a reload. */
    conversation: (request: Request) =>
      runMemberRoute(
        d,
        request,
        {
          name: 'assistant.conversation',
          readOnly: true,
          bucket: 'assistant:conversation',
          rule: { windowSeconds: 60, max: 120 },
        },
        async (caller) => {
          const roundId = new URL(request.url).searchParams.get('round');
          const place = parseValidated(
            assistantPlaceSchema,
            roundId === null ? { kind: 'prep' } : { kind: 'round', roundId },
          );
          await admit(caller, place);
          return Response.json(
            conversationView(
              await d.store.load({ actorId: caller.actorId, place }),
            ),
          );
        },
      ),
  };
}

/** The model, counting each call as one step of the turn. */
const counted =
  (model: Model, told: { steps: number }): Model =>
  (request, onText) => {
    told.steps += 1;
    return model(request, onText);
  };

function logTurn(
  logger: Logger,
  told: {
    readonly steps: number;
    readonly toolCalls: number;
    readonly reason: string;
  },
  durationMs: number,
) {
  const failed = told.reason === 'failed';
  logger.log(
    failed ? 'assistant.turn.failed' : 'assistant.turn.ended',
    {
      cause: told.reason,
      durationMs: Math.round(durationMs),
      steps: told.steps,
      toolCalls: told.toolCalls,
    },
    failed ? 'Assistant turn failed' : 'Assistant turn ended',
  );
}
