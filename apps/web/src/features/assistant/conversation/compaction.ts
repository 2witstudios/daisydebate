import type { Conversation, Message } from './conversation';

const sizeOf = (message: Message) =>
  message.role === 'assistant'
    ? message.text.length +
      message.calls.reduce(
        (sum, call) => sum + JSON.stringify(call.input).length,
        0,
      )
    : message.text.length;

/** What a tool result reads as once its content has been let go. */
export const stubOf = (summary: string) =>
  `[Earlier result removed to save space: ${summary}. Run the tool again if you need it.]`;

/**
 * The conversation within `budgetChars`. The oldest tool results give up
 * their content first, each becoming a one-line stub that says what it was;
 * what was said is kept. The last `keepRecent` messages are never touched,
 * so the step in progress always reads its own results.
 */
export function compact(
  conversation: Conversation,
  budgetChars: number,
  keepRecent = 8,
): Conversation {
  let size = conversation.messages.reduce((sum, m) => sum + sizeOf(m), 0);
  if (size <= budgetChars) return conversation;
  const last = conversation.messages.length - keepRecent;
  const messages = conversation.messages.map((message, index) => {
    if (size <= budgetChars || index >= last || message.role !== 'tool')
      return message;
    const stub = stubOf(message.summary);
    if (message.text.length <= stub.length) return message;
    size -= message.text.length - stub.length;
    return { ...message, text: stub };
  });
  return { ...conversation, messages };
}
