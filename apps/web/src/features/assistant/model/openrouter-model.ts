import type { OpenRouter, ToolChatMessage } from '@daisy/ai-voice';
import type { AssistantPlacePolicy } from '@daisy/config';
import type { Message } from '../conversation/conversation';
import type { Model } from './model';

/** A conversation message as the vendor adapter takes it. */
const wire = (message: Message): ToolChatMessage => {
  switch (message.role) {
    case 'member':
      return { role: 'user', content: message.text };
    case 'tool':
      return {
        role: 'tool',
        toolCallId: message.callId,
        content: message.text,
      };
    case 'assistant':
      return message.calls.length === 0
        ? { role: 'assistant', content: message.text }
        : {
            role: 'assistant',
            content: message.text,
            toolCalls: message.calls,
          };
  }
};

/**
 * The model port over OpenRouter, for one place's policy. Every request is
 * routed under zero data retention by the adapter; the model, its reasoning
 * effort and its output bound are the place's. An answer the vendor refused
 * to give is a failure of the turn, never an empty answer.
 */
export const openRouterModel =
  (openRouter: OpenRouter, policy: AssistantPlacePolicy): Model =>
  async (request, onText) => {
    const answer = await openRouter.completeWithTools(
      {
        model: policy.model,
        maxTokens: policy.maxOutputTokens,
        reasoning: policy.reasoning,
        signal: request.signal,
        timeoutMs: policy.deadlineMs,
        messages: [
          { role: 'system', content: request.system },
          ...request.messages.map(wire),
        ],
        tools: request.tools,
      },
      onText,
    );
    if (answer.refused) throw new Error('The model refused to answer');
    return { text: answer.text, calls: answer.toolCalls };
  };
