import { createOpenRouter } from '@daisy/ai-voice';
import { systemClock, systemId } from '@daisy/clock';
import type { AssistantPolicy } from '@daisy/config';
import { requireTestServices } from '@daisy/config';
import type { Identity } from '@daisy/auth';
import { noopErrorReporter } from '@daisy/observability';
import {
  assistantConversationSchema,
  assistantTurnEventSchema,
  type AssistantTurnEvent,
} from '@daisy/protocol/assistant-turn';
import { createRedis } from '@daisy/redis';
import { createBoundedTestClient, testNamespace } from '@daisy/redis/testing';
import { hostWaits } from '@daisy/worker/host';
import { createId } from '@paralleldrive/cuid2';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { redisConversationStore } from '../src/features/assistant/conversation/conversation-store';
import { openRouterModel } from '../src/features/assistant/model/openrouter-model';
import {
  scriptedOpenRouter,
  type ScriptedStep,
} from '../src/features/assistant/model/scripted-openrouter.test-support';
import { createTurnHandlers } from '../src/features/assistant/turn-handlers';
import { createDocumentOperations } from '../src/features/documents/document-operations';
import { openWebDatabase } from '../src/server/database';
import { createRecordingLogger } from '../src/server/test-loggers.test-support';
import { testDatabaseUrl, testRedisUrl, withSql } from './fixtures';

setupRitewayBun();
requireTestServices(process.env);

const ORIGIN = 'http://localhost:3000';
const place = {
  model: 'test/model',
  reasoning: 'low' as const,
  maxSteps: 6,
  maxCallsPerStep: 4,
  externalCalls: 0,
  deadlineMs: 20_000,
  maxOutputTokens: 1_000,
  contextChars: 100_000,
};
const policy: AssistantPolicy = {
  prep: place,
  round: place,
  conversationTtlSeconds: 120,
  turnsPerDay: 100,
};

type Person = { readonly userId: string; readonly actorId: string };

const seedPerson = async (): Promise<Person> => {
  const person = { userId: createId(), actorId: createId() };
  await withSql(async (sql) => {
    await sql`insert into users (id, username, email_verified) values (${person.userId}, ${person.userId}, true)`;
    await sql`insert into actors (id, kind, user_id) values (${person.actorId}, 'human', ${person.userId})`;
    await sql`insert into account_age (user_id, birth_month, version, recorded_at)
      values (${person.userId}, '1990-01', 1, now())`;
    await sql`insert into account_beta_access (user_id, state, requested_at, decided_at, provenance)
      values (${person.userId}, 'approved', now(), now(), 'signup')`;
  });
  return person;
};

const removePerson = ({ userId, actorId }: Person) =>
  withSql(async (sql) => {
    await sql`delete from documents where owner_actor_id = ${actorId}`;
    await sql`delete from account_beta_access where user_id = ${userId}`;
    await sql`delete from account_age where user_id = ${userId}`;
    await sql`delete from actors where id = ${actorId}`;
    await sql`delete from users where id = ${userId}`;
  });

/** The Assistant's real handlers over PostgreSQL, Redis and a scripted model. */
const withAssistant = async (
  script: readonly ScriptedStep[],
  run: (assistant: {
    readonly me: Person;
    readonly send: (input: unknown) => Promise<Response>;
    readonly events: (response: Response) => Promise<AssistantTurnEvent[]>;
    readonly read: () => Promise<Response>;
    readonly titles: () => Promise<string[]>;
    readonly requests: Record<string, unknown>[];
    readonly logs: { event: string; fields: unknown }[];
    readonly open: { released: boolean; configured: boolean };
  }) => Promise<void>,
) => {
  const me = await seedPerson();
  const database = openWebDatabase({
    waits: hostWaits,
    url: testDatabaseUrl,
    nextActorId: createId,
  });
  const redis = createRedis({
    url: testRedisUrl,
    namespace: testNamespace(createId()),
    client: createBoundedTestClient(testRedisUrl),
    waits: hostWaits,
  });
  const { fetch, requests } = scriptedOpenRouter(script);
  const openRouter = createOpenRouter({ apiKey: 'k', fetch, waits: hostWaits });
  const { logger, recorded } = createRecordingLogger();
  const open = { released: true, configured: true };
  const member: Identity = {
    state: 'member',
    username: 'ada',
    principal: { kind: 'user', ...me },
  };
  const handlersNow = () =>
    createTurnHandlers({
      logger,
      reporter: noopErrorReporter,
      origin: () => ORIGIN,
      identify: async () => member,
      limiter: () => ({
        consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
      }),
      policy: open.configured ? policy : undefined,
      released: async () => open.released,
      store: redisConversationStore(redis, policy.conversationTtlSeconds),
      modelFor: (kind) => openRouterModel(openRouter, policy[kind]),
      ports: {
        documents: createDocumentOperations({
          store: database,
          clock: systemClock,
          ids: systemId,
        }),
        round: { facts: async () => null, transcript: async () => null },
        web: null,
      },
      clock: systemClock,
      ids: systemId,
      waits: hostWaits,
    });
  try {
    await run({
      me,
      requests,
      logs: recorded,
      open,
      send: (input) =>
        handlersNow().turn(
          new Request(`${ORIGIN}/api/assistant/turns`, {
            method: 'POST',
            headers: { origin: ORIGIN, 'content-type': 'application/json' },
            body: JSON.stringify({ v: 1, place: { kind: 'prep' }, input }),
          }),
        ),
      events: async (response) =>
        (await response.text())
          .split('\n')
          .filter(Boolean)
          .map((line) => assistantTurnEventSchema.parse(JSON.parse(line))),
      read: () =>
        handlersNow().conversation(
          new Request(`${ORIGIN}/api/assistant/conversation`, {
            headers: { 'sec-fetch-site': 'same-origin' },
          }),
        ),
      titles: () =>
        withSql(
          (sql) =>
            sql`select title from documents where owner_actor_id = ${me.actorId} order by title`,
        ).then((rows: { title: string }[]) => rows.map((row) => row.title)),
    });
  } finally {
    redis.close();
    await database.close();
    await removePerson(me);
  }
};

const message = (text: string, openDocumentIds: string[] = []) => ({
  kind: 'message',
  text,
  openDocumentIds,
});
const word = (event: AssistantTurnEvent) =>
  event.type === 'tool-started'
    ? `start:${event.tool}`
    : event.type === 'tool-finished'
      ? event.outcome
      : event.type === 'turn-ended'
        ? `end:${event.reason}`
        : event.type === 'drive-changed'
          ? `drive:${event.change}`
          : event.type === 'action'
            ? `action:${event.action.kind}`
            : event.type;

describe('an Assistant turn over PostgreSQL, Redis and the model wire', () => {
  test('a case is drafted, stored, and remembered', async () => {
    await withAssistant(
      [
        {
          text: 'Drafting it now.',
          calls: [
            {
              id: 'call_1',
              name: 'create_document',
              input: {
                title: 'Neg case',
                folderId: null,
                content: '<h1>Neg case</h1><p>Contention one.</p>',
              },
            },
          ],
        },
        { text: 'Created Neg case with one contention.' },
      ],
      async ({ send, events, read, titles, requests, logs }) => {
        const response = await send(message('Draft a neg case'));
        const stream = (await events(response)).filter(
          (e) => e.type !== 'waiting',
        );
        const text = stream
          .flatMap((e) => (e.type === 'text' ? [e.text] : []))
          .join('');
        const view = assistantConversationSchema.parse(
          await (await read()).json(),
        );
        const second = requests[1]?.['messages'] as { role: string }[];
        assert({
          given:
            'a member asking for a case, and a model that creates a document then answers',
          should:
            'stream the turn as JSON lines, store the document, and send the tool’s result back to the model',
          actual: {
            type: response.headers.get('content-type'),
            stream: stream.filter((e) => e.type !== 'text').map(word),
            text,
            titles: await titles(),
            roles: second.map((one) => one.role),
            tools: (requests[0]?.['tools'] as unknown[]).length,
            provider: requests[0]?.['provider'],
          },
          expected: {
            type: 'application/x-ndjson; charset=utf-8',
            stream: [
              'turn-started',
              'start:create_document',
              'drive:created',
              'done',
              'end:answered',
            ],
            text: 'Drafting it now.Created Neg case with one contention.',
            titles: ['Neg case'],
            roles: ['system', 'user', 'assistant', 'tool'],
            tools: 16,
            provider: { zdr: true, require_parameters: true },
          },
        });
        assert({
          given: 'the conversation read back afterwards',
          should:
            'show what was said and each answer’s parts in order, never a tool’s content',
          actual: view.entries,
          expected: [
            { from: 'member', text: 'Draft a neg case' },
            {
              from: 'assistant',
              parts: [
                { kind: 'text', text: 'Drafting it now.' },
                {
                  kind: 'tool',
                  callId: 'call_1',
                  tool: 'create_document',
                  summary: 'Created “Neg case”',
                  outcome: 'done',
                },
                {
                  kind: 'text',
                  text: 'Created Neg case with one contention.',
                },
              ],
            },
          ],
        });
        const ended = logs.find((log) => log.event === 'assistant.turn.ended');
        const fields = ended?.fields as Record<string, unknown>;
        assert({
          given: 'the turn’s log line',
          should:
            'say how it ended with counts only, and nothing the member or the model wrote',
          actual: [
            fields['cause'],
            fields['steps'],
            fields['toolCalls'],
            JSON.stringify(logs).includes('Neg case'),
            JSON.stringify(logs).includes('Draft a neg'),
          ],
          expected: ['answered', 2, 1, false, false],
        });
      },
    );
  });

  test('a delete waits for the member across turns', async () => {
    const made = { documentId: '' };
    await withAssistant(
      [
        {
          calls: [
            {
              id: 'call_1',
              name: 'create_document',
              input: { title: 'Scratch', folderId: null, content: null },
            },
          ],
        },
        { text: 'Made it.' },
        () => ({
          calls: [
            {
              id: 'call_2',
              name: 'delete_document',
              input: { documentId: made.documentId },
            },
          ],
        }),
        { text: 'It is gone.' },
      ],
      async ({ send, events, read, titles, me }) => {
        await events(await send(message('Make a scratch document')));
        const [row] = await withSql(
          (sql) =>
            sql`select id from documents where owner_actor_id = ${me.actorId}`,
        );
        made.documentId = (row as { id: string }).id;
        const asked = await events(await send(message('Delete it')));
        const waiting = await titles();
        const view = assistantConversationSchema.parse(
          await (await read()).json(),
        );
        const [pending] = view.pending;
        const confirmed = await events(
          await send({
            kind: 'decisions',
            decisions: [
              { actionId: pending?.actionId ?? '', decision: 'accepted' },
            ],
            openDocumentIds: [],
          }),
        );
        assert({
          given:
            'a delete the model asked for, then the member’s confirmation in a later request',
          should:
            'ask and delete nothing, keep the question across requests, then delete once confirmed',
          actual: {
            asked: asked.filter((e) => e.type !== 'waiting').map(word),
            waiting,
            pending: pending?.kind === 'confirmation' ? pending.summary : null,
            confirmed: confirmed
              .filter((e) => e.type !== 'waiting' && e.type !== 'text')
              .map(word),
            after: await titles(),
          },
          expected: {
            asked: [
              'turn-started',
              'start:delete_document',
              'action:confirmation',
              'end:awaiting-member',
            ],
            waiting: ['Scratch'],
            pending: 'Delete “Scratch” for good',
            confirmed: [
              'turn-started',
              'start:delete_document',
              'drive:deleted',
              'done',
              'end:answered',
            ],
            after: [],
          },
        });
      },
    );
  });

  test('who the Assistant is for', async () => {
    await withAssistant([], async ({ send, read, open }) => {
      open.released = false;
      const flagOff = [
        (await send(message('Hi'))).status,
        (await read()).status,
      ];
      open.released = true;
      open.configured = false;
      const unconfigured = (await send(message('Hi'))).status;
      open.configured = true;
      const invalid = (
        await send({ kind: 'message', text: '', openDocumentIds: [] })
      ).status;
      assert({
        given:
          'the release flag closed, the Assistant unconfigured, and an empty message',
        should:
          'answer the first two as if the route were not there, and refuse the third as invalid',
        actual: [flagOff, unconfigured, invalid],
        expected: [[404, 404], 404, 400],
      });
    });
  });

  test('a reset forgets the conversation', async () => {
    await withAssistant(
      [{ text: 'Hello.' }],
      async ({ send, events, read }) => {
        await events(await send(message('Hi')));
        const before = assistantConversationSchema.parse(
          await (await read()).json(),
        );
        const reset = await send({ kind: 'reset' });
        const after = assistantConversationSchema.parse(
          await (await read()).json(),
        );
        assert({
          given: 'a conversation of one exchange, then a reset',
          should: 'forget it',
          actual: [before.entries.length, reset.status, after.entries],
          expected: [2, 200, []],
        });
      },
    );
  });
});
