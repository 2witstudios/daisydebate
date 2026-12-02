import { posix } from 'node:path';
/**
 * Declarative boundary rules for the architecture scan. Side-effect-free by
 * contract: unit tests import this module directly, so it must not touch the
 * filesystem or process state. The scan itself lives in check-boundaries.ts.
 */

// ADR 0911: the Round engine is one step function, so nothing needs ECS.
// No Adobe package is declared or loaded anywhere, the engine included
// (ADR 0024 had already rejected it in the browser).
export const isAdobePackage = (specifier: string): boolean =>
  specifier === '@adobe' || specifier.startsWith('@adobe/');

export const adobeBanIssue = (
  owner: string,
  specifier: string,
  kind: 'dependency' | 'import',
): string | null =>
  isAdobePackage(specifier)
    ? `${owner}: Adobe ${kind} ${specifier} is banned (ADR 0911)`
    : null;

/** Every field of a manifest that declares a package. */
export const manifestDependencyFields = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

/** Workspace suffixes (after `@daisy/`) each workspace may depend on. */
export const allowedWorkspaceDependencies: Record<string, readonly string[]> = {
  'debate-engine': ['clock', 'digest', 'errors', 'protocol', 'seeded-random'],
  // Seeded randomness is topic-agnostic: it knows a seed and nothing else.
  'seeded-random': ['digest'],
  clock: [],
  // R4.7: background loops, leases and shutdown over the clock's waits;
  // it knows no app, store or domain.
  worker: ['clock'],
  digest: [],
  // The tab engine is plain data in and out: no app, database, protocol or
  // Room engine, only seeded randomness and digests.
  'tab-engine': ['digest', 'seeded-random'],
  // AIDB: the OpenRouter voice layer reads the engine's turn table and the
  // protocol's ballot contract only.
  'ai-voice': ['clock', 'debate-engine', 'errors', 'protocol'],
  // VIDEO-1.4: isolated LiveKit vendor adapter; no competitive authority.
  media: ['clock', 'digest', 'errors', 'protocol', 'worker'],
  // ADR 0099: the hold worker's only credential is its broadcasts role.
  'broadcast-worker': [
    'clock',
    'config',
    'db',
    'debate-engine',
    'logger',
    'protocol',
    'worker',
  ],
  // ADR 0112: publishes released facts; its role reads them and nothing else.
  'audience-publisher': [
    'clock',
    'config',
    'db',
    'debate-engine',
    'logger',
    'protocol',
    'redis',
    'worker',
  ],
  // ADR 0107: builds from the hold; its role reaches only its jobs.
  'recording-worker': ['clock', 'config', 'db', 'logger', 'protocol', 'worker'],
  // ADR 0053: capture deployment discovers sessions read-only under
  // daisy_media_worker and writes only through signed web ingress.
  'media-worker': [
    'media',
    'ai-voice',
    'clock',
    'config',
    'db',
    'digest',
    'errors',
    'logger',
    'protocol',
    'worker',
  ],
  // ADR 0084: the log shipper reads the logger's vocabulary to admit
  // shipped lines; it holds no participant database or Redis credential.
  'log-shipper': ['clock', 'config', 'logger', 'worker'],
  protocol: ['clock'],
  // ADR 0048: pure capability evaluation consumes portable vocabulary only.
  auth: ['clock', 'digest', 'errors', 'protocol'],
  errors: ['protocol'],
  db: ['clock', 'config', 'digest', 'errors', 'protocol', 'worker'],
  redis: ['clock', 'config', 'digest', 'errors', 'protocol', 'worker'],
  config: [],
  ingress: ['config'],
  // Test-only: the redaction tests derive their secret keys from config's
  // schema (ADR 0019); the logger itself imports nothing from it.
  logger: ['config'],
  observability: ['clock', 'logger'],
  // ADR 0031 §12: the realtime deployment's explicit allowed edges. It
  // never depends on `debate-engine`, `apps/web` or a third-party socket
  // library. `@daisy/presence` is not yet a package (owned by a later RT
  // leaf); the edge is declared now so nothing else moves when it lands.
  // ADR 0077: the admin app holds no participant database or Redis
  // credential, so it never depends on @daisy/db or @daisy/redis; it reaches
  // the participant app only through the signed operator API (`auth`).
  admin: [
    'auth',
    'clock',
    'config',
    'digest',
    'errors',
    'logger',
    'protocol',
    'worker',
  ],
  realtime: [
    'ingress',
    'protocol',
    'auth',
    'db',
    'redis',
    'clock',
    'digest',
    'config',
    'errors',
    'logger',
    'observability',
    'presence',
    'worker',
  ],
};

/**
 * Mirrors `adobeBanIssue`'s shape: a pure predicate the scan and its
 * unit tests both call, so "a workspace's edges are mechanically enforced"
 * (ADR 0031 §12) is provable without re-deriving the rule in a test fixture.
 * A workspace absent from `allowedWorkspaceDependencies` is unrestricted.
 */
export const forbiddenDependencyIssue = (
  workspacePath: string,
  workspaceName: string,
  dependency: string,
  allowed: Readonly<Record<string, readonly string[]>>,
): string | null => {
  const restrictions = allowed[workspaceName.replace('@daisy/', '')];
  if (
    dependency.startsWith('@daisy/') &&
    restrictions &&
    !restrictions.includes(dependency.replace('@daisy/', ''))
  )
    return `${workspacePath}: forbidden dependency ${dependency}`;
  return null;
};

/**
 * A workspace import must name the package root or a subpath its `exports`
 * map declares (public API, e.g. `@daisy/errors/testing`); anything else
 * reaches into another package's files. Third-party subpaths are left to
 * the dependency rules.
 */
export const deepImportIssue = (
  specifier: string,
  exportsOf: (packageName: string) => unknown,
): string | null => {
  if (!specifier.startsWith('@daisy/')) return null;
  const packageName = specifier.split('/').slice(0, 2).join('/');
  if (specifier === packageName) return null;
  const exported = exportsOf(packageName);
  const subpath = `.${specifier.slice(packageName.length)}`;
  return exported !== null &&
    typeof exported === 'object' &&
    Object.hasOwn(exported, subpath)
    ? null
    : `workspace deep import ${specifier}`;
};

/**
 * Suites, a workspace's integration and e2e folders, test support, and a
 * workspace's Playwright configs (`playwright.config.ts` and a run's own,
 * such as `playwright.billing.config.ts`), which only configure test runs.
 */
export const TEST_CODE =
  /^(?:apps|packages)\/[^/]+\/(?:(?:integration|e2e)\/|playwright(?:\.[a-z]+)?\.config\.ts$)|(?:^|\/)test-support\/|\.(?:test|integration|e2e)\.tsx?$|\.test-support\.tsx?$/;

/**
 * A workspace's `./testing` subpath, any `*.test-support` module, or any
 * module in a `test-support/` folder.
 */
const TEST_SUPPORT_SPECIFIER =
  /^@daisy\/[^/]+\/testing$|\.test-support(?:\.tsx?)?$|(?:^|\/)test-support(?:\/|$)/;

/**
 * Test support (a workspace's `./testing` subpath, a `*.test-support` module
 * or a `test-support/` folder) builds fixtures and may import devDependencies
 * such as riteway: only test code may import it (ISSUE-167). Tab's sample
 * tournament is test support, so no production path serves it.
 */
export const testSupportIssue = (
  specifier: string,
  importer: string,
): string | null =>
  TEST_SUPPORT_SPECIFIER.test(specifier) && !TEST_CODE.test(importer)
    ? `production import of test support ${specifier}`
    : null;

// architecture-exception: ISSUE-1005
const samplesAwaitingWatch = 'apps/web/src/features/watch/debate-source.ts';

/**
 * Dependencies point inward: a feature in `apps/web` never imports `ui/`, and
 * sample data reaches it only as an argument from the page (ISSUE-1005). Tests
 * are edges too, so they may hand a feature a fixture.
 */
export const featureUiIssue = (
  specifier: string,
  importer: string,
): string | null => {
  if (
    !specifier.startsWith('.') ||
    !importer.startsWith('apps/web/src/features/') ||
    TEST_CODE.test(importer) ||
    importer === samplesAwaitingWatch
  )
    return null;
  const target = posix.normalize(
    posix.join(posix.dirname(importer), specifier),
  );
  return target.startsWith('apps/web/src/ui/')
    ? `feature imports ui ${specifier} (dependencies point inward)`
    : null;
};

/**
 * ADR 0043: the participant app hosts no admin routes or admin surfaces.
 * Privileged operations are pure domain operations taking an explicit
 * principal, wrapped later by a signed internal API for a separate admin
 * app. A path segment counts whether it names a route (plain or grouped,
 * e.g. `admin` or `(admin)`) or a file's base name (`admin.ts`,
 * `admin.test.tsx`); `administration.ts` is a different word and passes.
 */
export const adminSurfaceIssue = (relativePath: string): string | null => {
  if (!relativePath.startsWith('apps/web/src/')) return null;
  const isAdminSegment = (segment: string) =>
    segment.replace(/^\(|\)$/g, '').split('.')[0] === 'admin';
  return relativePath.split('/').some(isAdminSegment)
    ? `${relativePath}: admin surface in the participant app (ADR 0043)`
    : null;
};

/**
 * ADR 0079: the signed operator API serves only the private listener. No
 * Next route, page or action under `apps/web/src/app` may import it, so
 * the participant app never grows a route into operator authority.
 */
export const operatorApiIssue = (
  specifier: string,
  importer: string,
): string | null =>
  importer.startsWith('apps/web/src/app/') &&
  specifier.startsWith('.') &&
  posix
    .normalize(posix.join(posix.dirname(importer), specifier))
    .startsWith('apps/web/src/features/operator-api')
    ? `operator API imported from a Next route ${specifier} (ADR 0079)`
    : null;

/**
 * ISSUE-275: the repository's own `scripts/` holds the runner and tooling
 * (the whole-database Redis sweep among them); no workspace file, test or
 * product, may import from it, however the relative path is spelled (a
 * workspace's own `scripts/` folder is its own code). Package imports are
 * already limited to each package's `exports`, and `scripts/` is not a
 * package.
 */
export const runnerOnlyIssue = (
  specifier: string,
  importer: string,
): string | null =>
  specifier.startsWith('.') &&
  posix
    .normalize(posix.join(posix.dirname(importer), specifier))
    .startsWith('scripts/')
    ? `import of runner-only code from ${specifier}`
    : null;

/**
 * The owner's concept rule (ISSUE-745..752): round analysis and judging are
 * different features. Nothing of round analysis (its feature, UI and worker)
 * imports round judging or round ballots, and neither of those imports
 * round analysis; both read only neutral modules such as transcript evidence.
 */
const conceptGroups = {
  'round analysis': [
    'apps/web/src/features/round-analysis',
    'apps/web/src/ui/round-analysis',
  ],
  judging: [
    'apps/web/src/features/round-judging',
    'apps/web/src/features/round-ballots',
  ],
} as const;
const conceptOf = (path: string) =>
  (Object.keys(conceptGroups) as (keyof typeof conceptGroups)[]).find(
    (concept) =>
      conceptGroups[concept].some(
        (prefix) =>
          path === prefix ||
          path.startsWith(`${prefix}/`) ||
          path.startsWith(`${prefix}.`),
      ),
  );
export const conceptCouplingIssue = (
  specifier: string,
  importer: string,
): string | null => {
  if (!specifier.startsWith('.')) return null;
  const from = conceptOf(importer);
  const to = conceptOf(
    posix.normalize(posix.join(posix.dirname(importer), specifier)),
  );
  return from && to && from !== to
    ? `${from} imports ${to} ${specifier} (concept coupling)`
    : null;
};

/**
 * ADR 0111: one document manager, which a Round and Prep open. It may not know
 * either of them, so the dependency only ever points into it.
 */
const DOCUMENT_MANAGER = /^apps\/web\/src\/(features|ui)\/documents\//;
const OUTSIDE_THE_MANAGER =
  /^apps\/web\/src\/(app\/|(features|ui)\/(assistant|debate-room|rooms|prep|round[^/]*)\/)/;
export const documentManagerIssue = (
  specifier: string,
  importer: string,
): string | null => {
  if (!specifier.startsWith('.') || !DOCUMENT_MANAGER.test(importer))
    return null;
  const target = posix.normalize(
    posix.join(posix.dirname(importer), specifier),
  );
  return OUTSIDE_THE_MANAGER.test(target)
    ? `${importer}: the document manager imports ${specifier} (ADR 0111)`
    : null;
};

/**
 * The Assistant's parts (ADR 0979) meet only through their contracts, so each
 * can change alone. Checked here so the shape cannot erode quietly:
 *
 * - The turn and the gate decide; they know the tool contract and the model
 *   port, never a tool, a skill, a profile, a prompt, a vendor or the web.
 * - A tool wraps one operation; it never reaches the loop, the stream, the
 *   registry, a profile or a skill.
 * - Nothing outside the feature reaches inside it, except the panel's client
 *   state, its page read and its composition.
 * - The Assistant is not the bots, the judge or Round analysis: it imports
 *   none of them.
 */
const ASSISTANT = 'apps/web/src/features/assistant/';
const DECIDERS = /^(turn|gate)\//;
const DECIDERS_MAY_NOT =
  /^(tools\/(reading|writing|clipboard|web)\/|tools\/registry|skills\/|profiles\/|prompt\/|web\/|round\/|model\/openrouter-model|composition|turn-handlers|turn-stream)/;
const TOOLS = /^tools\/(reading|writing|clipboard|web)\//;
const TOOLS_MAY_NOT =
  /^(turn\/|gate\/|tools\/registry|skills\/|profiles\/|composition|turn-handlers|turn-stream|model\/|panel\/)/;
const ASSISTANT_PUBLIC = /^(panel\/|page-reads|composition)/;
const NOT_THE_ASSISTANT =
  /^apps\/web\/src\/features\/(round-bots|round-judging|round-ballots|round-analysis)(\/|$)/;
export const assistantPartsIssue = (
  specifier: string,
  importer: string,
): string | null => {
  if (!specifier.startsWith('.') || /\.test(-support)?\.tsx?$/.test(importer))
    return null;
  const target = posix.normalize(
    posix.join(posix.dirname(importer), specifier),
  );
  const inside = (path: string) =>
    path.startsWith(ASSISTANT) ? path.slice(ASSISTANT.length) : null;
  const [from, to] = [inside(importer), inside(target)];
  if (from !== null && NOT_THE_ASSISTANT.test(target))
    return `${importer}: the Assistant imports ${specifier}, another AI feature (ADR 0979)`;
  if (from === null)
    return to !== null &&
      !ASSISTANT_PUBLIC.test(to) &&
      !/^apps\/web\/(integration|e2e)\//.test(importer)
      ? `${importer}: imports the Assistant's ${to}; only its panel state, page read and composition are public (ADR 0979)`
      : null;
  if (to === null) return null;
  if (DECIDERS.test(from) && DECIDERS_MAY_NOT.test(to))
    return `${importer}: the turn and the gate import ${specifier}; they know no tool, skill, profile, prompt or vendor (ADR 0979)`;
  if (TOOLS.test(from) && TOOLS_MAY_NOT.test(to))
    return `${importer}: a tool imports ${specifier}; it knows nothing of the loop, the registry, a profile or a skill (ADR 0979)`;
  return null;
};

/**
 * ADR 0123: a recorder renders the stage, never a person, so the root layout
 * and every `(stage)` file stay clear of the visitor features (consent
 * banner, analytics, session refresh, draft privacy). Each visitor group's
 * layout renders them instead; a new overlay cannot reach a recording. The
 * rule checks direct imports only: a stage component that pulled one in
 * transitively would pass it, and the analytics-native e2e (no banner, no
 * analytics request on `/stage`) is the runtime proof.
 */
const STAGE_SURFACE = /^apps\/web\/src\/app\/(layout\.tsx$|\(stage\)\/)/;
const VISITOR_FEATURES =
  /^apps\/web\/src\/(app\/visitor-features|ui\/analytics\/|features\/analytics\/|ui\/auth\/session-refresh\/|ui\/documents\/document-draft-privacy)/;
export const stageSurfaceIssue = (
  specifier: string,
  importer: string,
): string | null => {
  if (!specifier.startsWith('.') || !STAGE_SURFACE.test(importer)) return null;
  const target = posix.normalize(
    posix.join(posix.dirname(importer), specifier),
  );
  return VISITOR_FEATURES.test(target)
    ? `${importer}: a visitor feature on the stage surface ${specifier} (ADR 0123)`
    : null;
};

/**
 * "Coach" and "coaching" are reserved for future human coaches (owner,
 * 2026-10-27): no AI feature may use the words. Product code is checked
 * (tests may name the word to prove it is absent); the only current users
 * are the onboarding choice of wanting to coach, the guardian link a
 * school's coach holds for a minor, Daisy Tab, where a coach is the
 * person who enters a school's debaters, billing, where a Club's coach
 * seats students (ADR 0146), /pricing, where Club is sold to coaches,
 * schools and families (decision 78), and a Youth Round's Recording, which a
 * youth debater's school coach may see and take down (ADR 0107, PYL-5), and
 * a minor's media release, which their school coach may hold (ADR 0151). All
 * of them mean a human.
 */
const humanCoaching = [
  'apps/web/src/features/legal/guardian-notices.ts',
  'packages/protocol/src/onboarding.ts',
  'packages/protocol/src/lobby/vocabulary.ts',
  'packages/db/src/schema/guardian-links.ts',
  'apps/web/src/ui/onboarding/',
  'apps/web/src/ui/mock/debate-room.test-support.ts',
  'apps/web/src/features/tab/',
  'apps/web/src/ui/tab/',
  'apps/web/src/features/billing/settings-view.ts',
  'apps/web/src/ui/billing/',
  'apps/web/src/ui/pricing/',
  'apps/web/src/ui/recording/recording-history/recording-history.tsx',
  // A minor's media release, which their school coach may hold (ADR 0151).
  'apps/web/src/ui/settings/media-release/media-release-section.tsx',
  // The audience pages (ADR 0935): /coach is written for a human coach, and
  // the pages that link to it name that reader.
  'apps/web/src/app/(shell)/coach/',
  'apps/web/src/features/marketing/',
  'apps/web/src/ui/marketing/',
  'apps/web/src/ui/about/about-page/about-page.tsx',
  // The business overview counts the onboarding choices by their own words
  // (docs/operations/business-overview.md): members who want to coach, and who have coached.
  'apps/admin/src/features/business/labels.ts',
  // The generated route list carries the page's own path.
  'packages/logger/src/app-routes.generated.ts',
];
export const reservedWordIssue = (file: string, word: string): string | null =>
  /coach/i.test(word) &&
  !TEST_CODE.test(file) &&
  !humanCoaching.some((path) => file.startsWith(path))
    ? `${file}: '${word}' uses the reserved word coach (human coaching only)`
    : null;

/** Runtime modules are supplied by the pinned Bun runtime, never package dependencies. */
export const isRuntimeImport = (specifier: string) =>
  specifier.startsWith('node:') ||
  specifier === 'bun' ||
  specifier === 'bun:test' ||
  specifier === 'bun:sqlite';
