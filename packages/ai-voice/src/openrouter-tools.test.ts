import { virtualClock } from '@daisy/clock/testing';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  createOpenRouter,
  isDefiniteProviderFailure,
  type Fetch,
  type ToolChatMessage,
} from './openrouter';

setupRitewayBun();

const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const toolPiece = (
  index: number,
  piece: { id?: string; name?: string; arguments?: string },
) =>
  event({
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index,
              ...(piece.id ? { id: piece.id } : {}),
              function: {
                ...(piece.name ? { name: piece.name } : {}),
                ...(piece.arguments !== undefined
                  ? { arguments: piece.arguments }
                  : {}),
              },
            },
          ],
        },
      },
    ],
  });
const sse = (chunks: readonly string[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks)
          controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }),
  );
const DONE = 'data: [DONE]\n\n';
const read = { name: 'read', description: 'Reads lines.', inputSchema: {} };
const asked = async (
  fetch: Fetch,
  messages: readonly ToolChatMessage[] = [],
) => {
  const heard: string[] = [];
  const outcome = await createOpenRouter({
    apiKey: 'k',
    fetch,
    waits: virtualClock(),
  })
    .completeWithTools(
      { model: 'm', messages, maxTokens: 10, tools: [read] },
      (text) => heard.push(text),
    )
    .then(
      (result) => result,
      (error: unknown) =>
        isDefiniteProviderFailure(error) ? 'definite' : 'uncertain',
    );
  return { heard, outcome };
};

describe('completeWithTools', () => {
  test('sends tools and the conversation in the wire form', async () => {
    let body: Record<string, unknown> = {};
    await asked(
      async (_url, init) => {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return sse([DONE]);
      },
      [
        { role: 'user', content: 'Find it.' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c1', name: 'read', input: { start: 1 } }],
        },
        { role: 'tool', toolCallId: 'c1', content: '1→Hello' },
      ],
    );
    assert({
      given: 'a conversation with a tool call and its result',
      should:
        'offer the tools only to endpoints that support them, under zero retention',
      actual: { tools: body['tools'], provider: body['provider'] },
      expected: {
        tools: [
          {
            type: 'function',
            function: {
              name: 'read',
              description: 'Reads lines.',
              parameters: {},
            },
          },
        ],
        provider: { zdr: true, require_parameters: true },
      },
    });
    assert({
      given: 'a conversation with a tool call and its result',
      should: 'spell each message as the vendor reads it',
      actual: body['messages'],
      expected: [
        { role: 'user', content: 'Find it.' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'c1',
              type: 'function',
              function: { name: 'read', arguments: '{"start":1}' },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'c1', content: '1→Hello' },
      ],
    });
  });

  test('assembles tool calls from their pieces', async () => {
    const result = await asked(async () =>
      sse([
        event({ choices: [{ delta: { content: 'Looking. ' } }] }),
        toolPiece(0, { id: 'c1', name: 'read', arguments: '{"sta' }),
        toolPiece(1, { id: 'c2', name: 'find', arguments: '' }),
        toolPiece(0, { arguments: 'rt":3}' }),
        event({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
        event({
          choices: [],
          usage: { prompt_tokens: 9, completion_tokens: 4 },
        }),
        DONE,
      ]),
    );
    assert({
      given: 'two tool calls whose pieces interleave',
      should: 'return each call whole, in order, with the text heard',
      actual: result,
      expected: {
        heard: ['Looking. '],
        outcome: {
          text: 'Looking. ',
          finish: 'other',
          refused: false,
          promptTokens: 9,
          completionTokens: 4,
          toolCalls: [
            { id: 'c1', name: 'read', input: { start: 3 } },
            { id: 'c2', name: 'find', input: {} },
          ],
        },
      },
    });
  });

  test('never returns part of a call', async () => {
    const cut = await asked(async () =>
      sse([toolPiece(0, { id: 'c1', name: 'read', arguments: '{"sta' })]),
    );
    const malformed = await asked(async () =>
      sse([toolPiece(0, { id: 'c1', name: 'read', arguments: '{"sta' }), DONE]),
    );
    const notAnObject = await asked(async () =>
      sse([toolPiece(0, { id: 'c1', name: 'read', arguments: '[1]' }), DONE]),
    );
    const nameless = await asked(async () =>
      sse([toolPiece(0, { id: 'c1', arguments: '{}' }), DONE]),
    );
    assert({
      given:
        'a stream cut mid-call, an unfinished input, a non-object input and a nameless call',
      should: 'fail each as uncertain, since the vendor served part of it',
      actual: [cut, malformed, notAnObject, nameless].map((r) => r.outcome),
      expected: ['uncertain', 'uncertain', 'uncertain', 'uncertain'],
    });
  });
});
