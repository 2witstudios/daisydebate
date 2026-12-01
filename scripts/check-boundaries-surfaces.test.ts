import {
  adminSurfaceIssue,
  conceptCouplingIssue,
  documentManagerIssue,
  assistantPartsIssue,
  featureUiIssue,
  reservedWordIssue,
  runnerOnlyIssue,
  stageSurfaceIssue,
  testSupportIssue,
} from './boundaries-rules';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';

setupRitewayBun();

describe('no admin surface in the participant app (ADR 0043)', () => {
  test('flags an admin route segment under the app router', () => {
    assert({
      given:
        'a route segment named admin, plain or grouped, under apps/web/src/app',
      should: 'report an admin surface issue',
      actual: [
        'apps/web/src/app/admin/page.tsx',
        'apps/web/src/app/(admin)/dashboard/page.tsx',
        'apps/web/src/app/api/admin/route.ts',
      ].map((file) => adminSurfaceIssue(file)),
      expected: [
        'apps/web/src/app/admin/page.tsx: admin surface in the participant app (ADR 0043)',
        'apps/web/src/app/(admin)/dashboard/page.tsx: admin surface in the participant app (ADR 0043)',
        'apps/web/src/app/api/admin/route.ts: admin surface in the participant app (ADR 0043)',
      ],
    });
  });

  test('flags a feature or module named admin anywhere under apps/web', () => {
    assert({
      given: 'a feature directory or a module file named admin',
      should: 'report an admin surface issue',
      actual: [
        'apps/web/src/features/admin/index.ts',
        'apps/web/src/lib/admin.ts',
        'apps/web/src/ui/admin.test.tsx',
      ].map((file) => adminSurfaceIssue(file)),
      expected: [
        'apps/web/src/features/admin/index.ts: admin surface in the participant app (ADR 0043)',
        'apps/web/src/lib/admin.ts: admin surface in the participant app (ADR 0043)',
        'apps/web/src/ui/admin.test.tsx: admin surface in the participant app (ADR 0043)',
      ],
    });
  });

  test('leaves ordinary participant routes, features and near-miss names alone', () => {
    assert({
      given:
        'legitimate participant paths and names that merely start with admin',
      should: 'report no issue',
      actual: [
        'apps/web/src/app/(shell)/profile/page.tsx',
        'apps/web/src/features/access/index.ts',
        'apps/web/src/lib/administration.ts',
        'packages/db/src/slots.ts',
      ].map((file) => adminSurfaceIssue(file)),
      expected: [null, null, null, null],
    });
  });
});

describe('test support subpaths', () => {
  test('admits a testing subpath from suites and test support', () => {
    assert({
      given:
        '@daisy/errors/testing imported by unit, integration, e2e and support files',
      should: 'report no issue',
      actual: [
        'packages/debate-engine/src/engine.test.ts',
        'apps/web/src/ui/app.test.tsx',
        'packages/db/integration/outbox.integration.ts',
        'apps/web/integration/fixtures.ts',
        'apps/web/e2e/support/accounts.ts',
        'packages/debate-engine/src/runtime.test-support.ts',
        'packages/redis/integration/test-support.ts',
      ].map((file) => testSupportIssue('@daisy/errors/testing', file)),
      expected: Array(7).fill(null),
    });
  });

  test("allows a testing subpath in a workspace's Playwright config", () => {
    assert({
      given: '@daisy/ai-voice/testing imported by a Playwright config',
      should: 'allow it: the config only configures test runs',
      actual: testSupportIssue(
        '@daisy/ai-voice/testing',
        'apps/web/playwright.config.ts',
      ),
      expected: null,
    });
  });

  test("allows test support in a workspace's own run config, but not a lookalike in source", () => {
    assert({
      given:
        'test support imported by playwright.billing.config.ts, and by a source file named like a config',
      should: 'allow the run config and refuse the source file',
      actual: [
        testSupportIssue(
          './src/features/billing/stripe-test-world.test-support',
          'apps/web/playwright.billing.config.ts',
        ),
        testSupportIssue(
          './stripe-test-world.test-support',
          'apps/web/src/playwright.billing.config.ts',
        ) !== null,
      ],
      expected: [null, true],
    });
  });

  test('refuses a testing subpath from production source', () => {
    assert({
      given: '@daisy/errors/testing imported by a production module',
      should: 'report the production import of test support',
      actual: [
        testSupportIssue('@daisy/errors/testing', 'packages/db/src/outbox.ts'),
        testSupportIssue(
          '@daisy/errors/testing',
          'apps/web/src/features/integration/sync.ts',
        ),
        testSupportIssue('@daisy/errors', 'packages/db/src/outbox.ts'),
      ],
      expected: [
        'production import of test support @daisy/errors/testing',
        'production import of test support @daisy/errors/testing',
        null,
      ],
    });
  });

  test('refuses a relative *.test-support module from production source (ISSUE-167)', () => {
    assert({
      given: 'a *.test-support module imported relatively by production code',
      should: 'report the production import of test support',
      actual: [
        testSupportIssue('./index.test-support', 'packages/db/src/index.ts'),
        testSupportIssue(
          '../auth/abuse.test-support.ts',
          'apps/web/src/features/account/username.ts',
        ),
        testSupportIssue('./support', 'packages/db/src/index.ts'),
      ],
      expected: [
        'production import of test support ./index.test-support',
        'production import of test support ../auth/abuse.test-support.ts',
        null,
      ],
    });
  });

  test('refuses a module in a test-support folder from production source', () => {
    assert({
      given:
        "a test-support folder's module, such as Tab's sample, imported by production code",
      should:
        'report the production import of test support, while test code may import it',
      actual: [
        testSupportIssue(
          './test-support',
          'apps/web/src/features/tab/league.ts',
        ),
        testSupportIssue(
          './test-support/sample/league',
          'apps/web/src/features/tab/league.ts',
        ),
        testSupportIssue(
          '../../features/tab/test-support/sample/draw',
          'apps/web/src/ui/tab/draw-board/draw-board.tsx',
        ),
        testSupportIssue(
          '../../features/tab/test-support/sample/draw',
          'apps/web/src/ui/tab/draw-board/draw-board.test.tsx',
        ),
        testSupportIssue(
          './draw',
          'apps/web/src/features/tab/test-support/sample/read-draw.ts',
        ),
        testSupportIssue(
          './support/sample',
          'apps/web/src/features/tab/league.ts',
        ),
      ],
      expected: [
        'production import of test support ./test-support',
        'production import of test support ./test-support/sample/league',
        'production import of test support ../../features/tab/test-support/sample/draw',
        null,
        null,
        null,
      ],
    });
  });

  test('admits a relative *.test-support module from test code', () => {
    assert({
      given: 'a *.test-support module imported by suites and other support',
      should: 'report no issue',
      actual: [
        'packages/db/src/index.test.ts',
        'packages/db/integration/username-claim.integration.ts',
        'apps/web/src/features/auth/email-change/email-change.test-support.ts',
      ].map((file) => testSupportIssue('./index.test-support', file)),
      expected: [null, null, null],
    });
  });
});

describe('runner-only code (ISSUE-275)', () => {
  test('no workspace file, test or product, may import from the root scripts/, however the path is spelled', () => {
    assert({
      given:
        'imports of the runner-only Redis sweep from integration, unit-test, product and deep-relative files',
      should: 'report each one',
      actual: [
        runnerOnlyIssue(
          '../../../scripts/redis-whole-database',
          'packages/redis/integration/x.integration.ts',
        ),
        runnerOnlyIssue(
          '../../../../../scripts/redis-whole-database.ts',
          'apps/web/src/features/x/x.test.ts',
        ),
        runnerOnlyIssue(
          '../../../scripts/redis-whole-database',
          'packages/redis/src/namespaces.ts',
        ),
        runnerOnlyIssue(
          '../../../scripts/../scripts/redis-whole-database',
          'apps/web/integration/x.integration.ts',
        ),
      ],
      expected: [
        'import of runner-only code from ../../../scripts/redis-whole-database',
        'import of runner-only code from ../../../../../scripts/redis-whole-database.ts',
        'import of runner-only code from ../../../scripts/redis-whole-database',
        'import of runner-only code from ../../../scripts/../scripts/redis-whole-database',
      ],
    });
  });

  test('negative control: sibling, package and a workspace’s own scripts/ imports are not runner-only', () => {
    assert({
      given:
        'a sibling import, a package import, a folder named like scripts inside a workspace, and apps/web’s own scripts/ folder',
      should: 'report none',
      actual: [
        runnerOnlyIssue('./namespaces', 'packages/redis/src/testing.ts'),
        runnerOnlyIssue('@daisy/redis/namespaces', 'apps/web/src/x.ts'),
        runnerOnlyIssue('../feature-scripts/x', 'apps/web/src/x.ts'),
        runnerOnlyIssue('../scripts/auth-load/x', 'apps/web/src/y.test.ts'),
      ],
      expected: [null, null, null, null],
    });
  });
});

describe('round analysis and judging stay separate concepts (ISSUE-745..752)', () => {
  test('flags an import across the two features, either way', () => {
    assert({
      given:
        'round analysis importing round judging, a ballot module and the judging worker, then judging importing round analysis',
      should: 'report concept coupling each time',
      actual: [
        conceptCouplingIssue(
          '../round-judging/prompt',
          'apps/web/src/features/round-analysis/operations.ts',
        ),
        conceptCouplingIssue(
          '../../features/round-ballots/reads',
          'apps/web/src/ui/round-analysis/round-analysis.tsx',
        ),
        conceptCouplingIssue(
          '../round-judging/workers',
          'apps/web/src/features/round-analysis/workers.ts',
        ),
        conceptCouplingIssue(
          '../round-analysis/policy',
          'apps/web/src/features/round-ballots/composition.ts',
        ),
      ].map((issue) => issue?.endsWith('(concept coupling)')),
      expected: [true, true, true, true],
    });
  });
  test('leaves neutral modules alone', () => {
    assert({
      given:
        'both features importing the neutral transcript evidence and provider budget',
      should: 'report no issue',
      actual: [
        conceptCouplingIssue(
          '../round-runtime/transcript-evidence',
          'apps/web/src/features/round-analysis/operations.ts',
        ),
        conceptCouplingIssue(
          '../../server/provider-budget',
          'apps/web/src/features/round-judging/operations.ts',
        ),
      ],
      expected: [null, null],
    });
  });
});

describe('coach is reserved for human coaches', () => {
  test('flags the word in product code and allows it in onboarding and tests', () => {
    assert({
      given:
        'coaching in a feature, Coach in UI copy, then the onboarding want choice and a test proving absence',
      should: 'flag only the product uses',
      actual: [
        reservedWordIssue(
          'apps/web/src/features/round-analysis/x.ts',
          'canCoach',
        ),
        reservedWordIssue('apps/web/src/ui/train/card.tsx', 'Coach prompts'),
        reservedWordIssue('packages/protocol/src/onboarding.ts', 'coach'),
        reservedWordIssue(
          'apps/web/src/ui/round-result/a.test.tsx',
          'coaching',
        ),
        reservedWordIssue('apps/web/src/ui/train/card.tsx', 'Practice prompts'),
      ].map((issue) => issue !== null),
      expected: [true, true, false, false, false],
    });
  });
});

describe('features never import ui (ISSUE-1005)', () => {
  test('flags a feature importing ui, sample data or otherwise', () => {
    assert({
      given: 'feature modules importing from ui/',
      should: 'report each as an inward dependency violation',
      actual: [
        featureUiIssue(
          '../../ui/mock/tournaments',
          'apps/web/src/features/tournaments/list-tournaments.ts',
        ),
        featureUiIssue(
          '../../../ui/theme/theme-provider',
          'apps/web/src/features/auth/confirmation/confirm-page.ts',
        ),
      ],
      expected: [
        'feature imports ui ../../ui/mock/tournaments (dependencies point inward)',
        'feature imports ui ../../../ui/theme/theme-provider (dependencies point inward)',
      ],
    });
  });

  test('allows every other edge', () => {
    assert({
      given:
        'a test fixture, a page, a ui module and a feature-to-feature import',
      should: 'report nothing',
      actual: [
        featureUiIssue(
          '../../ui/mock/tournaments',
          'apps/web/src/features/tournaments/filter.test.ts',
        ),
        featureUiIssue(
          '../../../ui/mock/tournament-source',
          'apps/web/src/app/(shell)/tournaments/page.tsx',
        ),
        featureUiIssue(
          '../../features/theme/theme-preference',
          'apps/web/src/ui/theme/theme-provider.tsx',
        ),
        featureUiIssue(
          '../destinations/destinations',
          'apps/web/src/features/play/options.ts',
        ),
      ],
      expected: [null, null, null, null],
    });
  });
});

describe('the document manager', () => {
  test('imports nothing from the places it opens', () => {
    assert({
      given: 'the manager importing a Round room, its feature, and a page',
      should: 'name each',
      actual: [
        documentManagerIssue(
          '../debate-room/room-state',
          'apps/web/src/ui/documents/file-tree.tsx',
        ),
        documentManagerIssue(
          '../../features/round-runtime/read-round',
          'apps/web/src/ui/documents/file-tree.tsx',
        ),
        documentManagerIssue(
          '../../app/x/page',
          'apps/web/src/features/documents/document.ts',
        ),
      ].map((issue) => issue !== null),
      expected: [true, true, true],
    });
  });

  test('a Round may import it, and it may import its own and shared code', () => {
    assert({
      given: 'a Round importing the manager, and the manager its own parts',
      should: 'pass',
      actual: [
        documentManagerIssue(
          '../documents/file-tree',
          'apps/web/src/ui/debate-room/room.tsx',
        ),
        documentManagerIssue(
          '../../features/documents/drive-tree',
          'apps/web/src/ui/documents/file-tree.tsx',
        ),
        documentManagerIssue(
          '../components/icon/icon',
          'apps/web/src/ui/documents/file-tree.tsx',
        ),
      ],
      expected: [null, null, null],
    });
  });
});

describe('the stage surface renders no visitor features (ADR 0123)', () => {
  test('flags a visitor feature in the root layout or a (stage) file', () => {
    assert({
      given: 'the root layout and stage files importing each visitor feature',
      should: 'name each',
      actual: [
        stageSurfaceIssue('./visitor-features', 'apps/web/src/app/layout.tsx'),
        stageSurfaceIssue(
          '../ui/analytics/consent-banner',
          'apps/web/src/app/layout.tsx',
        ),
        stageSurfaceIssue(
          '../../visitor-features',
          'apps/web/src/app/(stage)/stage/layout.tsx',
        ),
        stageSurfaceIssue(
          '../../../../ui/analytics/analytics-client',
          'apps/web/src/app/(stage)/stage/[captureId]/page.tsx',
        ),
        stageSurfaceIssue(
          '../../../../ui/auth/session-refresh/session-refresh',
          'apps/web/src/app/(stage)/stage/[captureId]/page.tsx',
        ),
        stageSurfaceIssue(
          '../../../../ui/documents/document-draft-privacy',
          'apps/web/src/app/(stage)/stage/[captureId]/page.tsx',
        ),
        stageSurfaceIssue(
          '../../../../features/analytics/client-adapter',
          'apps/web/src/app/(stage)/stage/[captureId]/page.tsx',
        ),
      ],
      expected: [
        'apps/web/src/app/layout.tsx: a visitor feature on the stage surface ./visitor-features (ADR 0123)',
        'apps/web/src/app/layout.tsx: a visitor feature on the stage surface ../ui/analytics/consent-banner (ADR 0123)',
        'apps/web/src/app/(stage)/stage/layout.tsx: a visitor feature on the stage surface ../../visitor-features (ADR 0123)',
        'apps/web/src/app/(stage)/stage/[captureId]/page.tsx: a visitor feature on the stage surface ../../../../ui/analytics/analytics-client (ADR 0123)',
        'apps/web/src/app/(stage)/stage/[captureId]/page.tsx: a visitor feature on the stage surface ../../../../ui/auth/session-refresh/session-refresh (ADR 0123)',
        'apps/web/src/app/(stage)/stage/[captureId]/page.tsx: a visitor feature on the stage surface ../../../../ui/documents/document-draft-privacy (ADR 0123)',
        'apps/web/src/app/(stage)/stage/[captureId]/page.tsx: a visitor feature on the stage surface ../../../../features/analytics/client-adapter (ADR 0123)',
      ],
    });
  });

  test('allows visitor layouts and the stage itself', () => {
    assert({
      given:
        'the visitor groups rendering the visitor features, and the stage importing the stage room',
      should: 'report nothing',
      actual: [
        stageSurfaceIssue(
          '../visitor-features',
          'apps/web/src/app/(shell)/layout.tsx',
        ),
        stageSurfaceIssue(
          '../visitor-features',
          'apps/web/src/app/(bare)/layout.tsx',
        ),
        stageSurfaceIssue(
          '../../../../ui/broadcast/stage-room',
          'apps/web/src/app/(stage)/stage/[captureId]/page.tsx',
        ),
        stageSurfaceIssue(
          '../ui/theme/theme-provider',
          'apps/web/src/app/layout.tsx',
        ),
      ],
      expected: [null, null, null, null],
    });
  });
});

describe('the Assistant’s parts', () => {
  const A = 'apps/web/src/features/assistant';
  const issue = (specifier: string, importer: string) =>
    assistantPartsIssue(specifier, importer) !== null;

  test('the turn and the gate know no tool, skill, profile, prompt or vendor', () => {
    assert({
      given:
        'the turn runner importing a tool, the registry, a skill, the prompt and the vendor model, and the gate importing the web',
      should: 'name each',
      actual: [
        issue('../tools/reading/read', `${A}/turn/run-turn.ts`),
        issue('../tools/registry', `${A}/turn/run-turn.ts`),
        issue('../skills/research', `${A}/turn/advance-turn.ts`),
        issue('../prompt/system-prompt', `${A}/turn/run-turn.ts`),
        issue('../model/openrouter-model', `${A}/turn/run-turn.ts`),
        issue('../web/guarded-fetch', `${A}/gate/gate.ts`),
      ],
      expected: [true, true, true, true, true, true],
    });
  });

  test('what the turn may import', () => {
    assert({
      given:
        'the turn runner importing the tool contract, the ports, the model port, the gate and the conversation',
      should: 'pass',
      actual: [
        issue('../tools/tool', `${A}/turn/run-turn.ts`),
        issue('../tools/ports', `${A}/turn/run-turn.ts`),
        issue('../model/model', `${A}/turn/run-turn.ts`),
        issue('../gate/gate', `${A}/turn/run-turn.ts`),
        issue('../conversation/compaction', `${A}/turn/run-turn.ts`),
      ],
      expected: [false, false, false, false, false],
    });
  });

  test('a tool knows nothing of the loop', () => {
    assert({
      given:
        'a tool importing the turn, the registry, a profile and the vendor model; and its own contract, a reader and a documents operation',
      should: 'name the first four and pass the rest',
      actual: [
        issue('../../turn/run-turn', `${A}/tools/writing/rename.ts`),
        issue('../registry', `${A}/tools/writing/rename.ts`),
        issue('../../profiles/profile', `${A}/tools/web/web-fetch.ts`),
        issue('../../model/model', `${A}/tools/reading/read.ts`),
        issue('../tool', `${A}/tools/writing/rename.ts`),
        issue('../../resources/read-resource', `${A}/tools/reading/read.ts`),
        issue(
          '../../../documents/document-lines',
          `${A}/tools/writing/replace-lines.ts`,
        ),
      ],
      expected: [true, true, true, true, false, false, false],
    });
  });

  test('what is public', () => {
    assert({
      given:
        'the panel importing the Assistant’s client state and its turn runner, a page importing its page read, a route its composition, and an integration suite its handlers',
      should: 'name only the import of the turn runner',
      actual: [
        issue(
          '../../features/assistant/panel/panel-state',
          'apps/web/src/ui/assistant/assistant-driver.ts',
        ),
        issue(
          '../../features/assistant/turn/run-turn',
          'apps/web/src/ui/assistant/assistant-driver.ts',
        ),
        issue(
          '../../../features/assistant/page-reads',
          'apps/web/src/app/(shell)/prep/page.tsx',
        ),
        issue(
          '../../../../features/assistant/composition',
          'apps/web/src/app/api/assistant/turns/route.ts',
        ),
        issue(
          '../src/features/assistant/turn-handlers',
          'apps/web/integration/assistant-turn.integration.ts',
        ),
      ],
      expected: [false, true, false, false, false],
    });
  });

  test('not the bots, the judge or Round analysis', () => {
    assert({
      given:
        'the Assistant importing round bots, judging and Round analysis, and the round runtime’s published reads',
      should: 'name the first three and pass the last',
      actual: [
        issue('../round-bots/generation', `${A}/composition.ts`),
        issue('../../round-judging/prompt', `${A}/prompt/system-prompt.ts`),
        issue('../round-analysis/operations', `${A}/composition.ts`),
        issue('../round-runtime/composition', `${A}/composition.ts`),
      ],
      expected: [true, true, true, false],
    });
  });

  test('the document manager does not know it', () => {
    assert({
      given: 'the document manager importing the Assistant',
      should: 'name it',
      actual:
        documentManagerIssue(
          '../assistant/assistant-panel',
          'apps/web/src/ui/documents/document-manager.tsx',
        ) !== null,
      expected: true,
    });
  });
});
