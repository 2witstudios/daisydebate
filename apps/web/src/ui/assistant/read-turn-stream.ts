import '../../lib/zod-jitless';
import {
  assistantTurnEventSchema,
  type AssistantTurnEvent,
} from '@daisy/protocol/assistant-turn';

/**
 * A turn's streamed response as its events, each as soon as its line is
 * whole. A line this build cannot read (a newer server's event) is skipped,
 * so a tab left open across a deploy keeps reading the events it knows.
 */
export async function* turnEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<AssistantTurnEvent, void, void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  const parsed = (line: string): AssistantTurnEvent[] => {
    if (line.trim() === '') return [];
    try {
      const event = assistantTurnEventSchema.safeParse(JSON.parse(line));
      return event.success ? [event.data] : [];
    } catch {
      return [];
    }
  };
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      pending += decoder.decode(next.value, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) yield* parsed(line);
    }
    yield* parsed(pending);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
