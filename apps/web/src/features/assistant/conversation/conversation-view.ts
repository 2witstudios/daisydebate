import type {
  AssistantConversationView,
  AssistantEntry,
  AssistantPart,
} from '@daisy/protocol/assistant-turn';
import type { Conversation } from './conversation';

/**
 * The conversation as the panel shows it after a reload: what the member
 * said, and each answer as its parts in order, words and one line per tool.
 * One answer may take several steps; they read as one entry. Tool content is
 * never part of it.
 */
export function conversationView(
  conversation: Conversation,
): AssistantConversationView {
  const entries: AssistantEntry[] = [];
  const answer = (part: AssistantPart) => {
    const last = entries.at(-1);
    if (last?.from === 'assistant')
      entries[entries.length - 1] = { ...last, parts: [...last.parts, part] };
    else entries.push({ from: 'assistant', parts: [part] });
  };
  for (const message of conversation.messages) {
    if (message.role === 'member')
      entries.push({ from: 'member', text: message.text });
    else if (message.role === 'assistant') {
      if (message.text !== '') answer({ kind: 'text', text: message.text });
    } else
      answer({
        kind: 'tool',
        callId: message.callId,
        tool: message.tool,
        summary: message.summary,
        outcome: message.outcome,
      });
  }
  return {
    v: 1,
    entries,
    pending: conversation.pending.map((pending) => pending.action),
  };
}
