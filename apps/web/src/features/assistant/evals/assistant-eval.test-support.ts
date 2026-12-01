/**
 * `bun assistant:eval [--model <id>] [--runs <n>] [--only <text>]`: holds the
 * Assistant to its scenarios against a real model. Each scenario runs the
 * production turn, gate and tools over an in-memory drive with a fixed Round
 * and web, then grades what the run did. Model output is not deterministic,
 * so this is a measure to watch, never a blocking gate; it needs
 * OPENROUTER_API_KEY and spends real calls. Nothing leaves this machine but
 * the scenarios' own fixed text.
 */
import { parseArgs } from 'node:util';
import { createOpenRouter } from '@daisy/ai-voice';
import { hostWaits } from '@daisy/worker/host';
import { openRouterModel } from '../model/openrouter-model';
import { checkText, passes, runSummary } from './grade.test-support';
import { runScenario } from './run-scenario.test-support';
import { scenarios } from './scenarios.test-support';

const { values } = parseArgs({
  options: {
    model: { type: 'string', default: 'anthropic/claude-sonnet-5.5' },
    runs: { type: 'string', default: '1' },
    only: { type: 'string' },
  },
});
const apiKey = process.env['OPENROUTER_API_KEY'];
if (!apiKey) throw new Error('OPENROUTER_API_KEY is not set in .env');
const openRouter = createOpenRouter({ apiKey, fetch, waits: hostWaits });
const model = openRouterModel(openRouter, {
  model: values.model,
  reasoning: 'low',
  maxSteps: 12,
  maxCallsPerStep: 6,
  externalCalls: 4,
  deadlineMs: 300_000,
  maxOutputTokens: 4_000,
  contextChars: 300_000,
});
/** The report goes to the terminal that ran it. */
const say = (line: string) => process.stdout.write(`${line}\n`);
const runs = Math.max(1, Number(values.runs) || 1);
const chosen = scenarios.filter(
  (scenario) => !values.only || scenario.name.includes(values.only),
);

let failed = 0;
for (const scenario of chosen) {
  for (let run = 1; run <= runs; run += 1) {
    const outcome = await runScenario(scenario, model).catch(
      (error: unknown) => error as Error,
    );
    if (outcome instanceof Error) {
      failed += 1;
      say(`✗ ${scenario.name} (run ${run}): the run failed`);
      continue;
    }
    const missed = scenario.checks.filter((check) => !passes(check, outcome));
    if (missed.length > 0) failed += 1;
    say(
      `${missed.length === 0 ? '✓' : '✗'} ${scenario.name} (run ${run})${missed.map((check) => `\n    missed: ${checkText(check)}`).join('')}`,
    );
    // What a failed run did, so a miss can be read without guessing.
    if (missed.length > 0) say(`    did: ${runSummary(outcome)}`);
  }
}
say(
  `\n${chosen.length * runs - failed} of ${chosen.length * runs} runs passed every check on ${values.model}.`,
);
process.exitCode = failed === 0 ? 0 : 1;
