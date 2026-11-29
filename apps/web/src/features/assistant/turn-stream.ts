import type { AssistantTurnEvent } from '@daisy/protocol/assistant-turn';

/** The response type of a streamed turn: one JSON event per line. */
export const TURN_STREAM_TYPE = 'application/x-ndjson; charset=utf-8';

/**
 * A turn as a streamed response body: each event the turn emits is one line
 * of JSON, sent as it happens. `run` is the turn; the stream closes when it
 * settles, and a turn that throws ends the stream with a failed ending so the
 * panel is never left waiting. The reader going away aborts `signal`.
 */
export function turnStream(
  run: (
    emit: (event: AssistantTurnEvent) => void,
    signal: AbortSignal,
  ) => Promise<void>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const gone = new AbortController();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let ended = false;
      const emit = (event: AssistantTurnEvent) => {
        if (gone.signal.aborted) return;
        if (event.type === 'turn-ended') ended = true;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // The reader left between the check and the write.
          gone.abort();
        }
      };
      void run(emit, gone.signal)
        .catch(() => undefined)
        .then(() => {
          if (!ended) emit({ v: 1, type: 'turn-ended', reason: 'failed' });
          if (!gone.signal.aborted) controller.close();
        });
    },
    cancel() {
      gone.abort();
    },
  });
}
