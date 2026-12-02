import { createAppError } from '@daisy/errors';
import { z } from 'zod';
import { requireProviderNotCancelled } from './cancellation';
import { finishOf, type CompletionFinish } from './completion-finish';
import { sseData } from './sse';

/** One chunk of a streamed completion; the last one carries the usage. */
const chunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullable().optional(),
            refusal: z.string().nullable().optional(),
            tool_calls: z
              .array(
                z.object({
                  index: z.number().int().nonnegative(),
                  id: z.string().nullable().optional(),
                  function: z
                    .object({
                      name: z.string().nullable().optional(),
                      arguments: z.string().nullable().optional(),
                    })
                    .optional(),
                }),
              )
              .nullable()
              .optional(),
          })
          .optional(),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .optional(),
  usage: z
    .object({ prompt_tokens: z.number(), completion_tokens: z.number() })
    .nullable()
    .optional(),
  /** A failure after the stream opened arrives as a chunk, never a status. */
  error: z.unknown().optional(),
});
type Chunk = z.infer<typeof chunkSchema>;

const broken = (how: string) =>
  createAppError('INFRASTRUCTURE', `OpenRouter completion stream ${how}`);

/** One event's chunk; anything that is not one, or reports an error, breaks the stream. */
function chunkOf(data: string): Chunk {
  const parsed = chunkSchema.safeParse(JSON.parse(data));
  if (!parsed.success) throw broken('answered an unexpected shape');
  if (parsed.data.error !== undefined) throw broken('failed');
  return parsed.data;
}

/** A tool the model asked for, whole: its input is the JSON object it wrote. */
export type ToolCall = {
  readonly id: string;
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
};

/** A tool call as its pieces arrive: the id and name once, the input in parts. */
type ToolCallPieces = { id: string; name: string; input: string };

/** The most tool calls one answer may hold; more is not an answer to act on. */
const MAX_TOOL_CALLS = 16;

/**
 * The whole calls these pieces make. A call with no id or name, or whose
 * input is not one JSON object, breaks the stream: half a call is never run.
 */
function toolCallsOf(pieces: readonly ToolCallPieces[]): readonly ToolCall[] {
  return pieces.map(({ id, name, input }) => {
    if (!id || !name) throw broken('answered a malformed tool call');
    let parsed: unknown;
    try {
      parsed = JSON.parse(input === '' ? '{}' : input);
    } catch {
      throw broken('answered a malformed tool call');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      throw broken('answered a malformed tool call');
    return { id, name, input: parsed as Record<string, unknown> };
  });
}

/**
 * Reads a streamed completion to its end marker, handing each piece of text
 * to `onText` as it arrives. A stream that reports an error, is not what was
 * asked for, or ends before its marker throws: the vendor served part of it,
 * so the caller treats that as uncertain, and the text already handed on
 * stays handed on.
 */
export async function readCompletionStream(
  body: ReadableStream<Uint8Array> | null,
  onText: (text: string) => void,
  signal?: AbortSignal,
) {
  const { text, finish, refused, promptTokens, completionTokens } =
    await readToolCompletionStream(body, onText, signal);
  return { text, finish, refused, promptTokens, completionTokens };
}

/**
 * The same read for a completion that was offered tools: the answer also
 * carries the tool calls the model asked for, each whole. They are known only
 * once the stream reaches its end marker, so a stream cut mid-call throws
 * like any other and no partial call is ever returned.
 */
export async function readToolCompletionStream(
  body: ReadableStream<Uint8Array> | null,
  onText: (text: string) => void,
  signal?: AbortSignal,
) {
  if (!body) throw broken('had no body');
  const calls: ToolCallPieces[] = [];
  let text = '',
    finish: CompletionFinish = 'none',
    refused = false,
    promptTokens = 0,
    completionTokens = 0;
  for await (const data of sseData(body)) {
    requireProviderNotCancelled(signal);
    if (data === '[DONE]')
      return {
        text,
        finish,
        refused,
        promptTokens,
        completionTokens,
        toolCalls: toolCallsOf(calls),
      };
    const { choices, usage } = chunkOf(data);
    const choice = choices?.[0];
    if (choice?.delta?.refusal) refused = true;
    if (choice?.finish_reason) finish = finishOf(choice.finish_reason);
    promptTokens = usage?.prompt_tokens ?? promptTokens;
    completionTokens = usage?.completion_tokens ?? completionTokens;
    for (const part of choice?.delta?.tool_calls ?? []) {
      if (part.index >= MAX_TOOL_CALLS)
        throw broken('asked for too many tools');
      const call = (calls[part.index] ??= { id: '', name: '', input: '' });
      call.id ||= part.id ?? '';
      call.name ||= part.function?.name ?? '';
      call.input += part.function?.arguments ?? '';
    }
    const piece = choice?.delta?.content;
    if (piece) {
      text += piece;
      onText(piece);
    }
  }
  throw broken('ended early');
}
