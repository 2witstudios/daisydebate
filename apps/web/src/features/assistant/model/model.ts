import type { Message, ToolCall } from '../conversation/conversation';

/** A tool as the model is told about it. */
export type ModelTool = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
};

export type ModelRequest = {
  readonly system: string;
  readonly messages: readonly Message[];
  readonly tools: readonly ModelTool[];
  readonly signal: AbortSignal;
};

/**
 * The model, as the turn sees it: a conversation and tools in, text as it is
 * written and whole tool calls out. Which vendor answers, on which wire, is
 * the adapter's business; a failure of any kind rejects.
 */
export type Model = (
  request: ModelRequest,
  onText: (text: string) => void,
) => Promise<{ readonly text: string; readonly calls: readonly ToolCall[] }>;
