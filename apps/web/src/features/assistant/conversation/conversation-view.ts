import type {
  AssistantConversationView,
  AssistantEntry,
} from '@daisy/protocol/assistant-turn';
import type { Conversation } from './conversation';

/**
 * The conversation as the panel shows it after a reload: what the member
 * said, what the Assistant said, and one line per tool it used. Tool content
 * is never part of it.
 */
export function conversationView(
  conversation: Conversation,
): AssistantConversationView {
  const entries: AssistantEntry[] = [];
  for (const message of conversation.messages) {
    const last = entries.at(-1);
    if (message.role === 'member') {
      entries.push({ from: 'member', text: message.text });
    } else if (message.role === 'assistant') {
      // One answer may take several steps: they read as one entry.
      if (last?.from === 'assistant')
        entries[entries.length - 1] = {
          ...last,
          text: [last.text, message.text].filter(Boolean).join('\n\n'),
        };
      else
        entries.push({ from: 'assistant', text: message.text, activity: [] });
    } else if (last?.from === 'assistant') {
      entries[entries.length - 1] = {
        ...last,
        activity: [
          ...last.activity,
          {
            callId: message.callId,
            tool: message.tool,
            summary: message.summary,
            outcome: message.outcome,
          },
        ],
      };
    }
  }
  return {
    v: 1,
    entries,
    pending: conversation.pending.map((pending) => pending.action),
  };
}
