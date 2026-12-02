import { fixedClock, sequentialId } from '@daisy/clock';
import { virtualClock } from '@daisy/clock/testing';
import {
  NOW,
  operationsOver,
  stored,
} from '../../documents/document-operations.test-support';
import { joinLines } from '../../documents/document-lines';
import { normalizeDocumentHtml } from '../../documents/normalize-html';
import { emptyConversation } from '../conversation/conversation';
import type { Model } from '../model/model';
import { profiles } from '../profiles/profile';
import { systemPrompt } from '../prompt/system-prompt';
import { roundFactsText } from '../tools/reading/read-round';
import { tools } from '../tools/registry';
import { runTurn } from '../turn/run-turn';
import type { WebPorts } from '../web/web';
import type { RunOutcome } from './grade.test-support';
import type { Scenario } from './scenarios.test-support';

const stable = (html: string) => {
  const stored = normalizeDocumentHtml(html);
  return stored.ok ? stored.html : html;
};

/**
 * Runs one scenario's turn as production runs it (the runner, the gate, every
 * tool, the real document operations over an in-memory drive) with `model`
 * answering. Only the drive's storage, the Round and the web are fixed.
 */
export async function runScenario(
  scenario: Scenario,
  model: Model,
  limits = { maxSteps: 12, maxCallsPerStep: 6, externalCalls: 4 },
): Promise<RunOutcome> {
  const { operations, documents } = operationsOver(
    scenario.documents.map((seed) =>
      stored({
        id: seed.id,
        title: seed.title,
        html: stable(seed.html),
        ...(seed.source ? { source: seed.source } : {}),
      }),
    ),
    Array.from(
      { length: 40 },
      (_, n) => `evalnew${String(n).padStart(17, '0')}`,
    ),
  );
  const snapshot = () =>
    Object.fromEntries(
      [...documents.values()].map((one) => [one.id, joinLines(one.html)]),
    );
  const before = snapshot();
  const requested: string[] = [];
  const web: WebPorts | null = scenario.web
    ? {
        search: async () => scenario.web?.results ?? [],
        fetchPage: async ({ url }) => {
          requested.push(url);
          const page = scenario.web?.pages[url];
          return page
            ? { ok: true, page }
            : { ok: false, reason: 'unreachable' };
        },
      }
    : null;
  const profile = profiles[scenario.place.kind];
  const ids = sequentialId('eval');
  const conversation = await runTurn(
    {
      model,
      tools: profile.tools.map((name) => tools[name]),
      ports: {
        documents: operations,
        round: {
          facts: async () => scenario.round?.facts ?? null,
          transcript: async () => scenario.round?.transcript ?? null,
        },
        web,
      },
      limits: {
        ...limits,
        deadlineMs: 600_000,
        contextChars: 300_000,
        heartbeatMs: 600_000,
      },
      system: systemPrompt({
        profile,
        now: NOW,
        round:
          scenario.place.kind === 'round' && scenario.round
            ? roundFactsText(scenario.place.roundId, scenario.round.facts)
            : null,
      }),
      principal: { userId: 'user-me', actorId: 'actor-me' },
      place: scenario.place,
      openDocumentIds: scenario.open ?? [],
      clock: fixedClock(NOW),
      // Ids the tools accept: 24 lowercase letters and digits.
      ids: {
        next: () =>
          `${ids.next().replace(/\W/g, '')}${'0'.repeat(24)}`.slice(0, 24),
      },
      waits: virtualClock(),
      signal: new AbortController().signal,
      emit: () => undefined,
      save: async () => undefined,
    },
    emptyConversation,
    {
      kind: 'message',
      text: scenario.message,
      openDocumentIds: scenario.open ? [...scenario.open] : [],
    },
  );
  return { conversation, before, after: snapshot(), requested };
}
