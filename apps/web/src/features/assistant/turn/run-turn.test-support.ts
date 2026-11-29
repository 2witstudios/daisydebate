import { z } from 'zod';
import { fixedClock, sequentialId } from '@daisy/clock';
import { virtualClock, type VirtualClock } from '@daisy/clock/testing';
import type {
  AssistantTurnEvent,
  AssistantTurnInput,
} from '@daisy/protocol/assistant-turn';
import {
  emptyConversation,
  type Conversation,
  type ToolCall,
} from '../conversation/conversation';
import type { Model, ModelRequest } from '../model/model';
import type { ToolPorts } from '../tools/ports';
import type { AnyTool, Tool, ToolResult } from '../tools/tool';
import { runTurn, type TurnLimits, type TurnRun } from './run-turn';

export const NOW = '2026-10-05T18:00:00.000Z';

/** One scripted model answer: text and calls, or a failure. */
export type ScriptedStep =
  { readonly text?: string; readonly calls?: readonly ToolCall[] } | 'fail';

/**
 * A model that answers from a script, one step per call, and records what it
 * was sent. Past the script's end it answers with no calls.
 */
export const scriptedModel = (steps: readonly ScriptedStep[]) => {
  const requests: ModelRequest[] = [];
  const model: Model = async (request, onText) => {
    requests.push(request);
    const step = steps[requests.length - 1] ?? { text: 'Done.' };
    if (step === 'fail') throw new Error('model unavailable');
    if (step.text) onText(step.text);
    return { text: step.text ?? '', calls: step.calls ?? [] };
  };
  return { model, requests };
};

export const call = (
  id: string,
  name: string,
  input: Record<string, unknown> = {},
): ToolCall => ({ id, name, input });

type FakeInput = { id?: string | undefined; url?: string | undefined };
const fakeInput = z.strictObject({
  id: z.string().optional(),
  url: z.string().optional(),
});
const base = (name: string, result?: ToolResult) => ({
  name,
  description: `Fake ${name}.`,
  input: fakeInput,
  summary: () => `Doing ${name}`,
  run: async (): Promise<ToolResult> =>
    result ?? {
      outcome: 'done',
      text: `${name} result`,
      summary: `Did ${name}`,
    },
});
type Run = Tool<FakeInput>['run'];
const held = (tool: Tool<FakeInput>) => tool as unknown as AnyTool;

/** Fake tools, one per effect: each answers a fixed result unless given a `run`. */
export const fakeTool = {
  read: (name: string, run?: Run) =>
    held({ ...base(name), effect: 'read', ...(run ? { run } : {}) }),
  write: (
    name: string,
    edits?: Extract<Tool<FakeInput>, { effect: 'write' }>['edits'],
  ) => held({ ...base(name), effect: 'write', ...(edits ? { edits } : {}) }),
  destructive: (
    name: string,
    confirm: Extract<Tool<FakeInput>, { effect: 'destructive' }>['confirm'],
    run: Run,
  ) => held({ ...base(name), effect: 'destructive', confirm, run }),
  external: (name: string) =>
    held({
      ...base(name),
      effect: 'external',
      url: (input) => input.url ?? '',
    }),
};

export const limits: TurnLimits = {
  maxSteps: 4,
  maxCallsPerStep: 4,
  externalCalls: 2,
  deadlineMs: 60_000,
  contextChars: 100_000,
  heartbeatMs: 10_000,
};

export const message = (text: string, openDocumentIds: string[] = []) =>
  ({ kind: 'message', text, openDocumentIds }) as const;

/** Runs one turn over fakes and reports what was streamed and what was saved. */
export async function turnOver(options: {
  readonly steps: readonly ScriptedStep[];
  readonly tools?: readonly AnyTool[];
  readonly conversation?: Conversation;
  readonly input?: Exclude<AssistantTurnInput, { readonly kind: 'reset' }>;
  readonly limits?: Partial<TurnLimits>;
  readonly signal?: AbortSignal;
  readonly clock?: VirtualClock;
  readonly ports?: ToolPorts;
}) {
  const events: AssistantTurnEvent[] = [];
  const saves: Conversation[] = [];
  const { model, requests } = scriptedModel(options.steps);
  const input = options.input ?? message('Hello');
  const run: TurnRun = {
    model,
    tools: options.tools ?? [],
    ports: options.ports ?? (null as unknown as ToolPorts),
    limits: { ...limits, ...options.limits },
    system: 'You are the Assistant.',
    principal: { userId: 'user-me', actorId: 'actor-me' },
    place: { kind: 'prep' },
    openDocumentIds: input.openDocumentIds,
    clock: fixedClock(NOW),
    ids: sequentialId('action'),
    waits: options.clock ?? virtualClock(),
    signal: options.signal ?? new AbortController().signal,
    emit: (event) => events.push(event),
    save: async (conversation) => void saves.push(conversation),
  };
  const conversation = await runTurn(
    run,
    options.conversation ?? emptyConversation,
    input,
  );
  return {
    conversation,
    events,
    saves,
    requests,
    /** Each event as one short word, the stream at a glance. */
    stream: events.map((event) =>
      event.type === 'tool-started'
        ? `start:${event.tool}`
        : event.type === 'tool-finished'
          ? `${event.outcome}${event.reason ? `:${event.reason}` : ''}`
          : event.type === 'turn-ended'
            ? `end:${event.reason}`
            : event.type === 'action'
              ? `action:${event.action.kind}`
              : event.type === 'drive-changed'
                ? `drive:${event.change}`
                : event.type,
    ),
  };
}
