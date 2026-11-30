import { test } from './support/fixtures';
import { proveHumanJudgedJourney } from './support/human-judged-journey';
import { proveUnjudgedJourney } from './support/unjudged-journey';
import { proveHumanBotJourney } from './support/bot-journey';
import { proveBotPointsJourney } from './support/bot-points-journey';
import { proveThreeBrowserRound } from './support/three-browser-journey';
import { proveMvpJourney } from './support/mvp-journey';

/**
 * Whole Rounds through the production server's autonomous services: no
 * fixture clock, maintenance callback, seeded ledger, transcript or ballot.
 * Each journey makes its own members and Room, so each is its own shard
 * group: at about two minutes apiece, one file of six cannot balance the
 * Launch shards (e2e.yml).
 */
test.describe.configure({ mode: 'parallel' });

test('actual shared human judging completes through autonomous maintenance and native/enhanced ballots', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  await proveHumanJudgedJourney(browser);
});

test('actual zero-judge Round finishes unjudged through autonomous maintenance', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  await proveUnjudgedJourney(browser);
});

test('actual human against a bot is spoken by the provider and decided by the AI judge', async ({
  browser,
}) => {
  test.setTimeout(
    420_000 + Math.max(0, Number(process.env.E2E_BOT_SPEECH_MS ?? 0) - 60_000),
  );
  await proveHumanBotJourney(browser);
});

test('a bot takes points of information: it offers with its question ready and ends its own point, and accepts, replies and resumes (BOTI-3, BOTI-4)', async ({
  browser,
}) => {
  test.setTimeout(360_000);
  await proveBotPointsJourney(browser);
});

test('three browsers play one human Round to a ballot and start the next match in a distinct Room', async ({
  browser,
}) => {
  test.setTimeout(480_000);
  await proveThreeBrowserRound(browser);
});

test('the unranked beta MVP: a pending member is denied, two members meet in the Lobby, play, read the result and transcript, and find it in their history (ISSUE-639)', async ({
  browser,
}) => {
  test.setTimeout(480_000);
  await proveMvpJourney(browser);
});
