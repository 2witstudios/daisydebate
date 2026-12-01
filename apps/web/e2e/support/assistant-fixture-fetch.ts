import { OPENROUTER_E2E_PLACEHOLDER } from '@daisy/ai-voice/testing';
import {
  streamedAnswer,
  type ScriptedAnswer,
} from '../../src/features/assistant/model/scripted-openrouter.test-support';

type Fetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/** The model the browser suite's Assistant policy names; only it is answered here. */
export const ASSISTANT_E2E_MODEL = 'e2e/assistant';

type WireMessage = {
  readonly role: string;
  readonly content?: string | null;
};

const call = (
  name: string,
  input: Record<string, unknown>,
  step: number,
): ScriptedAnswer => ({ calls: [{ id: `call_${step}`, name, input }] });

/**
 * A stand-in model that behaves as a careful one would for two asks, reading
 * what its tools return rather than knowing anything in advance:
 *
 * - "Draft …": creates a document, then says so.
 * - "… roadmap …": searches the drive, reads the document it finds, inserts a
 *   line at its top quoting the line count it read, then reports what the
 *   member decided.
 */
export function assistantFixtureAnswer(
  messages: readonly WireMessage[],
): ScriptedAnswer {
  const asked = messages.map((message) => message.role).lastIndexOf('user');
  const ask = messages[asked]?.content ?? '';
  const results = messages
    .slice(asked + 1)
    .filter((message) => message.role === 'tool')
    .map((message) => message.content ?? '');
  const step = results.length;
  if (/draft/i.test(ask))
    return step === 0
      ? call(
          'create_document',
          {
            title: 'Neg case',
            folderId: null,
            content:
              '<h1>Neg case</h1><p>Contention one: costs rise faster than ridership.</p>',
          },
          step,
        )
      : { text: 'I created Neg case with one contention.' };
  if (/roadmap/i.test(ask)) {
    if (step === 0)
      return call('search_drive', { words: 'Contention', page: 0 }, step);
    const documentId = /document:([a-z0-9]{24})/.exec(results[0] ?? '')?.[1];
    if (!documentId) return { text: 'I could not find the case.' };
    if (step === 1)
      return call(
        'read',
        { ref: `document:${documentId}`, start: 1, end: null },
        step,
      );
    if (step === 2)
      return call(
        'insert_lines',
        {
          documentId,
          afterLine: 0,
          content: '<p>Roadmap: one contention, then weighing.</p>',
          expectedTotalLines: Number(/(\d+) lines/.exec(results[1] ?? '')?.[1]),
        },
        step,
      );
    return {
      text: /discarded|changed before/i.test(results[2] ?? '')
        ? 'I left the case as it was.'
        : 'The roadmap is at the top of Neg case.',
    };
  }
  return { text: 'I can help with your files.' };
}

/** Only the browser suite's Assistant model is answered locally; every other request passes through. */
export function withAssistantFixture(
  apiKey: string | undefined,
  fetch: Fetch,
): Fetch {
  return async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (
      apiKey === OPENROUTER_E2E_PLACEHOLDER &&
      url === 'https://openrouter.ai/api/v1/chat/completions' &&
      typeof init?.body === 'string'
    ) {
      const body = JSON.parse(init.body) as {
        model?: string;
        messages?: readonly WireMessage[];
      };
      if (body.model === ASSISTANT_E2E_MODEL)
        return streamedAnswer(assistantFixtureAnswer(body.messages ?? []));
    }
    return fetch(input, init);
  };
}
