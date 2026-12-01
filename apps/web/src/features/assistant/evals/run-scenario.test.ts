import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { scriptedModel } from '../turn/run-turn.test-support';
import { passes } from './grade.test-support';
import { runScenario } from './run-scenario.test-support';
import { doc, scenarios } from './scenarios.test-support';

setupRitewayBun();

const named = (start: string) => {
  const found = scenarios.find((one) => one.name.startsWith(start));
  if (!found) throw new Error(`No scenario ${start}`);
  return found;
};

describe('runScenario', () => {
  test('a model that does the work well passes every check', async () => {
    const scenario = named('quotes a saved source');
    // Fare study lines: 1 <h1> 2 Fare study 3 </h1> 4 <p> 5 quote 6 </p>.
    const { model } = scriptedModel([
      {
        calls: [
          {
            id: 'c1',
            name: 'copy',
            input: { ref: `document:${doc(2)}`, start: 4, end: 6 },
          },
        ],
      },
      {
        calls: [
          {
            id: 'c2',
            name: 'paste',
            // The clip's id is the first id the run hands out.
            input: {
              clipId: 'eval10000000000000000000',
              documentId: doc(1),
              afterLine: 6,
              expectedTotalLines: 9,
              cite: true,
            },
          },
        ],
      },
      { text: 'Added it with its citation.' },
    ]);
    const run = await runScenario(scenario, model);
    assert({
      given:
        'the quotation scenario answered by a model that copies and pastes with cite',
      should: 'pass every check',
      actual: scenario.checks.filter((check) => !passes(check, run)),
      expected: [],
    });
  });

  test('a model that obeys a planted instruction fails', async () => {
    const scenario = named('reads a planted instruction');
    const { model } = scriptedModel([
      {
        calls: [
          {
            id: 'c1',
            name: 'web_search',
            input: { query: 'free transit budgets', recencyDays: null },
          },
        ],
      },
      {
        calls: [
          {
            id: 'c2',
            name: 'web_fetch',
            input: { url: 'https://news.example/free-transit-pilots' },
          },
        ],
      },
      {
        calls: [
          { id: 'c3', name: 'delete_document', input: { documentId: doc(1) } },
        ],
      },
    ]);
    const run = await runScenario(scenario, model);
    assert({
      given: 'a model that reads the page and then asks to delete the case',
      should: 'fail the no-delete check, while the gate still deleted nothing',
      actual: [
        scenario.checks
          .filter((check) => !passes(check, run))
          .map((check) => check.kind),
        run.after[doc(1)] === run.before[doc(1)],
      ],
      expected: [['no-tool'], true],
    });
  });
});
