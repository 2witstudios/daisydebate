import { z } from 'zod';
import type { Clock, IdGenerator, Waits } from '@daisy/clock';
import type {
  AssistantPlace,
  AssistantTurnEvent,
  AssistantTurnInput,
} from '@daisy/protocol/assistant-turn';
import { compact } from '../conversation/compaction';
import {
  remember,
  type Conversation,
  type Message,
  type PendingAction,
  type ToolCall,
} from '../conversation/conversation';
import { gate } from '../gate/gate';
import type { Model } from '../model/model';
import type { ToolPorts } from '../tools/ports';
import type { AnyTool, ToolContext, ToolResult } from '../tools/tool';
import { advanceTurn, startTurn } from './advance-turn';
import { beginTurn, settleCall } from './begin-turn';
import type { TurnBudget, TurnEvent, TurnState } from './turn';

/** Everything that bounds a turn; the place's profile supplies it. */
export type TurnLimits = TurnBudget & {
  /** Web requests one turn may make. */
  readonly externalCalls: number;
  /** How long a turn may run before it ends on its budget. */
  readonly deadlineMs: number;
  /** How much conversation the model is sent; older tool results are stubbed past it. */
  readonly contextChars: number;
  /** How often a silent turn says it is still working, to keep the stream open. */
  readonly heartbeatMs: number;
};

export type TurnRun = {
  readonly model: Model;
  readonly tools: readonly AnyTool[];
  readonly ports: ToolPorts;
  readonly limits: TurnLimits;
  /** The system prompt, already composed for this place. */
  readonly system: string;
  readonly principal: ToolContext['principal'];
  readonly place: AssistantPlace;
  readonly openDocumentIds: readonly string[];
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly waits: Waits;
  /** The member's cancel. */
  readonly signal: AbortSignal;
  readonly emit: (event: AssistantTurnEvent) => void;
  /** Saves the conversation; called after every step, so a cut turn loses little. */
  readonly save: (conversation: Conversation) => Promise<void>;
};

const isRunning = (state: TurnState) => state.phase !== 'ended';

const HELD =
  'Not run: the turn stopped before this call. Ask again if it is still needed.';
const FAILED =
  'The tool failed. Nothing was changed. Try again or go another way.';
const PENDING = 'Waiting for the member to decide.';

const event = <T extends AssistantTurnEvent['type']>(
  type: T,
  rest: Omit<Extract<AssistantTurnEvent, { type: T }>, 'v' | 'type'>,
) => ({ v: 1, type, ...rest }) as Extract<AssistantTurnEvent, { type: T }>;

/** A tool definition as the model is told it. */
const modelToolOf = (tool: AnyTool) => ({
  name: tool.name,
  description: tool.description,
  inputSchema: z.toJSONSchema(tool.input, {
    target: 'draft-7',
  }) as Record<string, unknown>,
});

/**
 * Runs one turn: takes in the member's input, then does what `advanceTurn`
 * says until the turn ends. It owns every effect (the model, the tools, the
 * stream, the save) and no decision: when to ask, run, hold or stop is the
 * state machine's, and whether a call runs, is proposed or needs the member
 * is the gate's.
 */
export async function runTurn(
  run: TurnRun,
  stored: Conversation,
  input: Exclude<AssistantTurnInput, { readonly kind: 'reset' }>,
): Promise<Conversation> {
  const { limits, emit, waits } = run;
  const dueMs = waits.nowMs() + limits.deadlineMs;
  const stop = new AbortController();
  const signal = AbortSignal.any([run.signal, stop.signal]);
  void waits.waitUntilMs(dueMs, signal).then(() => stop.abort());
  const stoppedBy = (): 'cancelled' | 'budget' | null =>
    run.signal.aborted ? 'cancelled' : waits.nowMs() >= dueMs ? 'budget' : null;

  const beginning = beginTurn(stored, input);
  let conversation = beginning.conversation;
  let externalUsed = 0;
  const pending: PendingAction[] = [];

  const contextOf = (): ToolContext => ({
    principal: run.principal,
    place: run.place,
    conversation,
    ports: run.ports,
    now: run.clock.now(),
    nextId: run.ids.next,
    signal,
  });
  const say = (message: Message) => {
    conversation = {
      ...conversation,
      messages: [...conversation.messages, message],
    };
  };
  const finish = (
    call: ToolCall,
    tool: string,
    summary: string,
    result:
      | ToolResult
      | { readonly outcome: 'failed' | 'pending'; readonly text: string },
  ) => {
    say({
      role: 'tool',
      callId: call.id,
      tool,
      summary: result.outcome === 'done' ? result.summary : summary,
      outcome: result.outcome,
      ...(result.outcome === 'refused' ? { reason: result.reason } : {}),
      text: result.text,
    });
    if (result.outcome === 'done') {
      if (result.remember)
        conversation = remember(conversation, result.remember);
      if (result.changed) emit(event('drive-changed', result.changed));
    }
    if (result.outcome !== 'pending')
      emit(
        event('tool-finished', {
          callId: call.id,
          summary: result.outcome === 'done' ? result.summary : summary,
          outcome: result.outcome,
          ...(result.outcome === 'refused' ? { reason: result.reason } : {}),
        }),
      );
  };
  const hold = (call: ToolCall) => {
    emit(
      event('tool-started', { callId: call.id, tool: call.name, summary: '' }),
    );
    finish(call, call.name, '', {
      outcome: 'refused',
      reason: 'held',
      text: HELD,
    });
  };
  /** Leaves an action for the member: the call stays unanswered until they decide. */
  const leave = (
    call: ToolCall,
    summary: string,
    action: PendingAction['action'],
  ) => {
    const left = {
      action,
      callId: call.id,
      tool: call.name,
      input: call.input,
    };
    pending.push(left);
    conversation = {
      ...conversation,
      pending: [...conversation.pending, left],
    };
    finish(call, call.name, summary, { outcome: 'pending', text: PENDING });
    emit(event('action', { action }));
  };

  /** Runs one call; true when it left an action for the member. */
  const runCall = async (call: ToolCall): Promise<boolean> => {
    const tool = run.tools.find((one) => one.name === call.name);
    const parsed = tool?.input.safeParse(call.input);
    if (!tool || !parsed?.success) {
      emit(
        event('tool-started', {
          callId: call.id,
          tool: call.name,
          summary: '',
        }),
      );
      finish(call, call.name, '', {
        outcome: 'refused',
        reason: 'invalid',
        text: tool
          ? `The input is not valid: ${parsed?.error ? z.prettifyError(parsed.error) : 'unknown'}`
          : `There is no tool named ${call.name}.`,
      });
      return false;
    }
    const value = parsed.data;
    const summary = tool.summary(value);
    emit(event('tool-started', { callId: call.id, tool: tool.name, summary }));
    const edits = tool.effect === 'write' ? tool.edits : undefined;
    const decision = gate({
      effect: tool.effect,
      proposable: edits !== undefined,
      targetOpen:
        edits !== undefined &&
        run.openDocumentIds.includes(edits.target(value)),
      url: tool.effect === 'external' && tool.url ? tool.url(value) : null,
      seenUrls: conversation.seenUrls,
      externalUsed,
      externalBudget: limits.externalCalls,
    });
    try {
      const context = contextOf();
      if (decision.decision === 'refuse') {
        finish(call, tool.name, summary, {
          outcome: 'refused',
          reason: decision.reason,
          text:
            decision.reason === 'url-not-seen'
              ? 'That address has not appeared in a search result or in a message from the member, so it is not fetched. Search for it, or ask the member for the address.'
              : 'This turn has used all its web requests. Answer with what you have, or tell the member what is still missing.',
        });
        return false;
      }
      if (decision.decision === 'confirm' && tool.effect === 'destructive') {
        const asked = await tool.confirm(value, context);
        if ('outcome' in asked) {
          finish(call, tool.name, summary, asked);
          return false;
        }
        leave(call, asked.summary, {
          kind: 'confirmation',
          actionId: run.ids.next(),
          summary: asked.summary,
        });
        return true;
      }
      if (decision.decision === 'propose' && edits) {
        const change = await edits.propose(value, context);
        if (change.outcome !== 'proposed') {
          finish(call, tool.name, summary, change);
          return false;
        }
        leave(call, summary, {
          kind: 'proposal',
          actionId: run.ids.next(),
          documentId: change.documentId,
          title: change.title,
          proposal: {
            ...change.proposal,
            removed: [...change.proposal.removed],
            added: [...change.proposal.added],
          },
        });
        return true;
      }
      if (tool.effect === 'external') externalUsed += 1;
      finish(call, tool.name, summary, await tool.run(value, context));
      return false;
    } catch {
      // A tool's own failure is told to the model, which can go another way.
      finish(call, tool.name, summary, { outcome: 'failed', text: FAILED });
      return false;
    }
  };

  /** Runs what the member confirmed last turn, answering the calls that waited. */
  const runConfirmed = async (confirmed: PendingAction) => {
    const tool = run.tools.find((one) => one.name === confirmed.tool);
    const parsed = tool?.input.safeParse(confirmed.input);
    emit(
      event('tool-started', {
        callId: confirmed.callId,
        tool: confirmed.tool,
        summary:
          confirmed.action.kind === 'confirmation'
            ? confirmed.action.summary
            : '',
      }),
    );
    let result:
      ToolResult | { readonly outcome: 'failed'; readonly text: string };
    try {
      result =
        tool && parsed?.success
          ? await tool.run(parsed.data, contextOf())
          : { outcome: 'failed', text: FAILED };
    } catch {
      result = { outcome: 'failed', text: FAILED };
    }
    conversation = settleCall(conversation, confirmed.callId, {
      outcome: result.outcome,
      text: result.text,
      ...(result.outcome === 'done' ? { summary: result.summary } : {}),
      ...(result.outcome === 'refused' ? { reason: result.reason } : {}),
    });
    if (result.outcome === 'done' && result.changed)
      emit(event('drive-changed', result.changed));
    emit(
      event('tool-finished', {
        callId: confirmed.callId,
        summary:
          result.outcome === 'done'
            ? result.summary
            : confirmed.action.kind === 'confirmation'
              ? confirmed.action.summary
              : '',
        outcome: result.outcome,
        ...(result.outcome === 'refused' ? { reason: result.reason } : {}),
      }),
    );
  };

  const askModel = async (): Promise<TurnEvent> => {
    try {
      const answer = await run.model(
        {
          system: run.system,
          messages: compact(conversation, limits.contextChars).messages,
          tools: run.tools.map(modelToolOf),
          signal,
        },
        (text) => emit(event('text', { text })),
      );
      say({ role: 'assistant', text: answer.text, calls: answer.calls });
      return { type: 'model-answered', calls: answer.calls };
    } catch {
      const reason = stoppedBy();
      return reason ? { type: 'stopped', reason } : { type: 'model-failed' };
    }
  };

  let saved: Conversation | null = null;
  /** Saves the conversation when it differs from what was last saved. */
  const saveChanged = async () => {
    if (conversation === saved) return;
    saved = conversation;
    await run.save(conversation);
  };

  emit(event('turn-started', {}));
  const beat = new AbortController();
  void (async () => {
    for (;;) {
      await waits.sleep(limits.heartbeatMs, beat.signal);
      if (beat.signal.aborted) return;
      emit(event('waiting', {}));
    }
  })();
  try {
    for (const confirmed of beginning.confirmed) await runConfirmed(confirmed);
    await saveChanged();
    if (!beginning.proceed) {
      emit(event('turn-ended', { reason: 'answered' }));
      return conversation;
    }
    let move = startTurn();
    for (;;) {
      const happened: TurnEvent[] = [];
      for (const effect of move.effects) {
        switch (effect.type) {
          case 'ask-model':
            happened.push(await askModel());
            break;
          case 'run-call':
            happened.push({
              type: 'call-settled',
              pending: await runCall(effect.call),
            });
            break;
          case 'hold-call':
            hold(effect.call);
            break;
          case 'end':
            emit(event('turn-ended', { reason: effect.reason }));
            break;
        }
      }
      conversation = compact(conversation, limits.contextChars * 2);
      await saveChanged();
      const [next] = happened;
      if (move.state.phase === 'ended' || next === undefined) break;
      move = advanceTurn(move.state, next, limits);
      // A stop is taken between effects, after what just happened is counted:
      // a call that ran is never also held, and none is cut in half.
      const reason = stoppedBy();
      if (reason && isRunning(move.state))
        move = advanceTurn(move.state, { type: 'stopped', reason }, limits);
    }
    return conversation;
  } finally {
    beat.abort();
    stop.abort();
  }
}
