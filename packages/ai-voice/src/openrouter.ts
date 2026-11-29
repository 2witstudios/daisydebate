import { deadlineSignal, type Waits } from '@daisy/clock';
import { createAppError, isAppError } from '@daisy/errors';
import { z } from 'zod';
import { readPcmSpeech, requireSpeechNotCancelled } from './pcm';
import { requireProviderNotCancelled } from './cancellation';
import { readTranscription } from './transcription-response';
import {
  readCompletionStream,
  readToolCompletionStream,
  type ToolCall,
} from './completion-stream';
import { finishOf } from './completion-finish';

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export type ChatMessage = {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
};

export type CompletionRequest = {
  readonly signal?: AbortSignal;
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly maxTokens: number;
  readonly temperature?: number;
  /** Ask the model for a JSON object (structured output). */
  readonly json?: boolean;
  /**
   * Ask for output constrained to this schema, served only by an endpoint
   * supporting it. The caller still validates the answer.
   */
  readonly outputSchema?: {
    readonly name: string;
    readonly schema: Record<string, unknown>;
  };
  /**
   * How hard the model thinks before answering; its reasoning is never
   * returned. Some models require reasoning and refuse 'none'.
   */
  readonly reasoning?: 'none' | 'low' | 'medium' | 'high';
  /** This call's own time bound, in place of the client's default (a judging stage's). */
  readonly timeoutMs?: number;
};

/** A tool offered to the model: its input is described as a JSON Schema object. */
export type ToolDefinition = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
};

/**
 * One message of a conversation that uses tools: what `ChatMessage` holds,
 * plus an assistant message that asked for tools and each tool's result.
 */
export type ToolChatMessage =
  | ChatMessage
  | {
      readonly role: 'assistant';
      readonly content: string;
      readonly toolCalls: readonly ToolCall[];
    }
  | {
      readonly role: 'tool';
      readonly toolCallId: string;
      readonly content: string;
    };

export type ToolCompletionRequest = Omit<
  CompletionRequest,
  'messages' | 'json' | 'outputSchema'
> & {
  readonly messages: readonly ToolChatMessage[];
  readonly tools: readonly ToolDefinition[];
};

/** A conversation message as the vendor's wire spells it. */
const wireMessage = (message: ToolChatMessage) => {
  if (message.role === 'tool')
    return {
      role: 'tool',
      tool_call_id: message.toolCallId,
      content: message.content,
    };
  if (message.role !== 'assistant' || !('toolCalls' in message))
    return { role: message.role, content: message.content };
  return {
    role: 'assistant',
    content: message.content === '' ? null : message.content,
    tool_calls: message.toolCalls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.input) },
    })),
  };
};

const BASE = 'https://openrouter.ai/api/v1';

/**
 * Only providers that retain no prompts or outputs serve these requests
 * (OpenRouter's zero-data-retention routing): debate speech is personal data.
 */
const DATA_POLICY = { zdr: true } as const;

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable(),
          refusal: z.string().nullable().optional(),
        }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1),
  usage: z
    .object({ prompt_tokens: z.number(), completion_tokens: z.number() })
    .optional(),
});
const definiteFailures = new WeakSet<Error>();
/**
 * The vendor certainly did not serve the call: it refused the request itself
 * (a 4xx other than 408), or the call was cancelled before it was sent. Nothing else is certain, since an
 * unreachable or unreadable call may still have been served and billed.
 */
export const isDefiniteProviderFailure = (error: unknown): boolean =>
  error instanceof Error && definiteFailures.has(error);
const rateLimits = new WeakSet<Error>();
const unhealable = new WeakSet<Error>();
/** The vendor refused the request itself, so an identical retry cannot succeed. */
const requestRefusals: ReadonlySet<number> = new Set([400, 404, 422]);
/**
 * A retry of this same request cannot succeed. A key, credit or permission
 * failure is not one of these: an operator can fix it while the job still waits.
 */
export const isUnhealableProviderRefusal = (error: unknown): boolean =>
  error instanceof Error && unhealable.has(error);
/**
 * A retry may succeed: every uncertain failure, and a rate limit (429), which
 * is a definite refusal for now. Never another vendor refusal, nor a call
 * cancelled before it was sent. A caller checks its own signal first: a call
 * cancelled in flight stays uncertain, since it may have been served
 * (VIDEO-4.1-r8).
 */
export const isTransientProviderFailure = (error: unknown): boolean =>
  error instanceof Error &&
  (rateLimits.has(error) || !definiteFailures.has(error));
/**
 * The vendor itself refused the request before serving it. A 408 or any 5xx
 * can follow a call the vendor already served and billed (ISSUE-458-r1).
 */
const vendorRefused = (status: number) =>
  status >= 400 && status < 500 && status !== 408;
const definite = (error: Error) => {
  definiteFailures.add(error);
  return error;
};

/**
 * The OpenRouter adapter behind the TTS, STT and LLM ports. Every failure,
 * timeout or malformed answer is an `INFRASTRUCTURE` AppError whose cause
 * names the status only: a vendor's response body never travels further.
 */
export function createOpenRouter({
  apiKey,
  fetch,
  timeoutMs = 60_000,
  appUrl,
  waits,
}: {
  readonly apiKey: string;
  readonly fetch: Fetch;
  readonly timeoutMs?: number;
  /** The time each call's bound is measured on (R4.7). */
  readonly waits: Waits;
  /** Sent as HTTP-Referer for OpenRouter's app attribution. */
  readonly appUrl?: string;
}) {
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'X-Title': 'Daisy',
    ...(appUrl ? { 'HTTP-Referer': appUrl } : {}),
  };
  /**
   * Posts `body` and reads its answer with `read`. `timeoutMs`, or the
   * call's own `limitMs`, bounds the whole call, body included. A streamed
   * answer is as long as it is, so for `streamed` it bounds only the wait for
   * the response to begin; the caller watches the stream itself.
   */
  const post = async <T>(
    path: string,
    body: unknown,
    signal: AbortSignal | undefined,
    read: (response: Response) => Promise<T>,
    {
      streamed = false,
      limitMs = timeoutMs,
    }: {
      readonly streamed?: boolean;
      readonly limitMs?: number | undefined;
    } = {},
  ): Promise<T> => {
    if (signal?.aborted)
      throw definite(
        createAppError('CONFLICT', 'Provider operation cancelled'),
      );
    const bound = deadlineSignal(waits, limitMs);
    try {
      let response: Response;
      try {
        response = await fetch(`${BASE}${path}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: signal
            ? AbortSignal.any([signal, bound.signal])
            : bound.signal,
        });
      } catch (cause) {
        requireProviderNotCancelled(signal);
        throw createAppError(
          'INFRASTRUCTURE',
          `OpenRouter ${path} unreachable`,
          cause,
        );
      } finally {
        // A streamed call's bound ends once the response begins; any other
        // call's bound stays armed through its body.
        if (streamed) bound.clear();
      }
      if (!response.ok) {
        await response.body?.cancel();
        const failure = createAppError(
          'INFRASTRUCTURE',
          `OpenRouter ${path} answered ${response.status}`,
        );
        if (response.status === 429) rateLimits.add(failure);
        if (requestRefusals.has(response.status)) unhealable.add(failure);
        throw vendorRefused(response.status) ? definite(failure) : failure;
      }
      return await read(response);
    } finally {
      bound.clear();
    }
  };
  const parse = <T>(schema: z.ZodType<T>, value: unknown, path: string): T => {
    const result = schema.safeParse(value);
    if (!result.success)
      throw createAppError(
        'INFRASTRUCTURE',
        `OpenRouter ${path} answered an unexpected shape`,
      );
    return result.data;
  };
  /** Reads an answer's body; a failure mid-read is an INFRASTRUCTURE error. */
  const reading = async <T>(
    path: string,
    read: () => Promise<T>,
    signal?: AbortSignal,
  ) => {
    try {
      requireProviderNotCancelled(signal);
      const result = await read();
      requireProviderNotCancelled(signal);
      return result;
    } catch (cause) {
      requireProviderNotCancelled(signal);
      if (isAppError(cause)) throw cause;
      throw createAppError(
        'INFRASTRUCTURE',
        `OpenRouter ${path} answer could not be read`,
        cause,
      );
    }
  };
  /** What every chat request sends, whatever it asks the model for. */
  const chatBase = (
    request: Omit<CompletionRequest, 'messages' | 'json' | 'outputSchema'>,
  ) => ({
    model: request.model,
    max_tokens: request.maxTokens,
    ...(request.temperature !== undefined
      ? { temperature: request.temperature }
      : {}),
    ...(request.reasoning
      ? { reasoning: { effort: request.reasoning, exclude: true } }
      : {}),
  });
  const chatBody = (request: CompletionRequest) => ({
    ...chatBase(request),
    messages: request.messages,
    ...(request.json ? { response_format: { type: 'json_object' } } : {}),
    ...(request.outputSchema
      ? {
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: request.outputSchema.name,
              strict: true,
              schema: request.outputSchema.schema,
            },
          },
        }
      : {}),
    provider: request.outputSchema
      ? { ...DATA_POLICY, require_parameters: true }
      : DATA_POLICY,
  });
  return {
    async complete(request: CompletionRequest) {
      const body = parse(
        completionSchema,
        await post(
          '/chat/completions',
          chatBody(request),
          request.signal,
          (response) =>
            reading('/chat/completions', () => response.json(), request.signal),
          { limitMs: request.timeoutMs },
        ),
        '/chat/completions',
      );
      return {
        text: body.choices[0]!.message.content ?? '',
        finish: finishOf(body.choices[0]!.finish_reason),
        refused: Boolean(body.choices[0]!.message.refusal),
        promptTokens: body.usage?.prompt_tokens ?? 0,
        completionTokens: body.usage?.completion_tokens ?? 0,
      };
    },
    /**
     * The same answer as `complete`, read as it is written: `onText` gets
     * each piece of text as it arrives, and the result (with the token usage
     * the last chunk carries) resolves once the stream ends. A stream that
     * breaks, reports an error or ends before its end marker fails as
     * uncertain, since the vendor served at least part of it.
     */
    async completeStreamed(
      request: CompletionRequest,
      onText: (text: string) => void,
    ) {
      const path = '/chat/completions';
      return post(
        path,
        { ...chatBody(request), stream: true, usage: { include: true } },
        request.signal,
        (response) =>
          reading(
            path,
            () => readCompletionStream(response.body, onText, request.signal),
            request.signal,
          ),
        { streamed: true, limitMs: request.timeoutMs },
      );
    },
    /**
     * A streamed answer from a model offered `tools`: text is handed to
     * `onText` as it arrives, and the result carries the tool calls the model
     * asked for, each whole. Only an endpoint that supports tools serves it. A
     * stream cut mid-call fails as uncertain; a partial call is never returned.
     */
    async completeWithTools(
      request: ToolCompletionRequest,
      onText: (text: string) => void,
    ) {
      const path = '/chat/completions';
      return post(
        path,
        {
          ...chatBase(request),
          messages: request.messages.map(wireMessage),
          tools: request.tools.map((tool) => ({
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.inputSchema,
            },
          })),
          provider: { ...DATA_POLICY, require_parameters: true },
          stream: true,
          usage: { include: true },
        },
        request.signal,
        (response) =>
          reading(
            path,
            () =>
              readToolCompletionStream(response.body, onText, request.signal),
            request.signal,
          ),
        { streamed: true, limitMs: request.timeoutMs },
      );
    },
    /** Validated in-memory PCM for the server publication worker, never a transcript. */
    async speakPcm({
      model,
      voice,
      text,
      signal,
    }: {
      readonly model: string;
      readonly voice: string;
      readonly text: string;
      readonly signal?: AbortSignal;
    }) {
      requireSpeechNotCancelled(signal);
      return post(
        '/audio/speech',
        {
          model,
          input: text,
          voice,
          response_format: 'pcm',
          provider: DATA_POLICY,
        },
        signal,
        (response) =>
          reading('/audio/speech', () =>
            readPcmSpeech(response, text.length, signal),
          ),
      );
    },
    async transcribe({
      model,
      audioBase64,
      format,
      signal,
    }: {
      readonly model: string;
      readonly audioBase64: string;
      readonly format: 'webm' | 'ogg' | 'mp4' | 'wav';
      readonly signal?: AbortSignal;
    }) {
      return post(
        '/audio/transcriptions',
        {
          model,
          input_audio: { data: audioBase64, format },
          language: 'en',
          provider: DATA_POLICY,
        },
        signal,
        (response) =>
          reading(
            '/audio/transcriptions',
            () => readTranscription(response, signal),
            signal,
          ),
      );
    },
  };
}

export type OpenRouter = ReturnType<typeof createOpenRouter>;
