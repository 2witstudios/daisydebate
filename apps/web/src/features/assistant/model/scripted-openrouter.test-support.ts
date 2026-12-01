/**
 * Answers OpenRouter chat requests from a script, as the server-sent event
 * stream the real service writes: one scripted step per request, text in two
 * pieces and each tool call's input split across two chunks. The real
 * adapter and model port run unchanged over it, so the wire format and the
 * stream parser are part of what a turn test proves.
 */
export type ScriptedAnswer = {
  readonly text?: string;
  readonly calls?: readonly {
    readonly id: string;
    readonly name: string;
    readonly input: Readonly<Record<string, unknown>>;
  }[];
};

const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

const chunksOf = (answer: ScriptedAnswer): string[] => {
  const text = answer.text ?? '';
  const half = Math.ceil(text.length / 2);
  return [
    ': OPENROUTER PROCESSING\n\n',
    ...[text.slice(0, half), text.slice(half)]
      .filter(Boolean)
      .map((content) => event({ choices: [{ delta: { content } }] })),
    ...(answer.calls ?? []).flatMap((call, index) => {
      const input = JSON.stringify(call.input);
      const cut = Math.ceil(input.length / 2);
      return [
        event({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index,
                    id: call.id,
                    function: {
                      name: call.name,
                      arguments: input.slice(0, cut),
                    },
                  },
                ],
              },
            },
          ],
        }),
        event({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index, function: { arguments: input.slice(cut) } },
                ],
              },
            },
          ],
        }),
      ];
    }),
    event({
      choices: [
        {
          delta: {},
          finish_reason: answer.calls?.length ? 'tool_calls' : 'stop',
        },
      ],
    }),
    event({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
    'data: [DONE]\n\n',
  ];
};

/** A `fetch` that plays the script and records each request's JSON body. */
/** One scripted answer as the streamed response the service would send. */
export const streamedAnswer = (answer: ScriptedAnswer): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunksOf(answer))
          controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );

/** A step known up front, or one decided when the model is asked. */
export type ScriptedStep = ScriptedAnswer | (() => ScriptedAnswer);

export function scriptedOpenRouter(script: readonly ScriptedStep[]) {
  const requests: Record<string, unknown>[] = [];
  const fetch = async (_url: string, init: RequestInit): Promise<Response> => {
    requests.push(JSON.parse(init.body as string) as Record<string, unknown>);
    const step = script[requests.length - 1] ?? { text: 'Done.' };
    const answer = typeof step === 'function' ? step() : step;
    return streamedAnswer(answer);
  };
  return { fetch, requests };
}
