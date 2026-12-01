# Testing

Four tiers, all runnable locally. Faster tiers must not require slower
infrastructure. All unit tests follow TDD and the RITEway format (ADR 0014);
`packages/debate-engine/src/engine.test.ts` is the canonical example. Generic
AIDD/Vitest guidance is overridden here by Bun and RITEway (ADR 0021), and
`@daisy/errors` plus native `Error.cause` replaces `error-causes`. `bun policy`
enforces the ADR-linked, time-bounded exception registry.

## Tiers

1. **Unit/domain (`bun run test`)** — every package's `src/`. Debate engine
   contract tests run the real step function; protocol, config, errors,
   logger, observability, and web HTTP-boundary tests are deterministic and
   need no services, no Next boot, no network.
2. **Integration (`bun test:integration`)** — real PostgreSQL and Redis via
   Compose, plus the web vertical: the foundation proof API exercised through
   actual route handlers (validation, principal, engine, persistence, error
   mapping). Requires `bun slot:up`, which migrates this checkout's test
   database. Suites are discovered, not listed: each workspace's
   `test:integration` runs `scripts/test-integration.ts`, which runs every
   `integration/**/*.integration.ts`. The root `bun test:integration` runs
   one workspace at a time (`--concurrency=1`) to bound load on the shared
   stack. CI runs four isolated workers, each with its own service containers,
   with serial workspace/file execution inside each worker (see below).
   Every run has a database of its own (below), so workspaces cannot
   interfere through rows or triggers. A suite that
   drains the outbox, or triggers a drain with the poll switched off, first
   waits for its row with `waitForOutboxFinality` (`@daisy/db/testing`):
   `pg_snapshot_xmin` is cluster-wide, so on the shared local stack another
   checkout's open transaction holds a committed row back (ISSUE-82, ADR
   0032 §1).
   **Test Redis (ISSUE-237, ADR 0034).** Each slot's suites write to their own
   Redis database (`TEST_REDIS_URL`; a worktree's is `2 + its port block`).
   Name a suite's namespace with `testNamespace(createId())` from
   `@daisy/redis/testing`, so it is a `t3-` namespace the runner can sweep, and
   open Redis only with `openTestRedis(url)`, which returns a frozen wrapper
   (no constructor, no raw client behind it) that allows a fixed set of
   commands and scans only under one test namespace (every `MATCH` of a `SCAN`
   must be anchored there); lint refuses any `RedisClient` or `redis` import
   from `bun` in an integration file. Hand code under test a client from
   `createBoundedTestClient(url)`: no key it writes is immortal or outlives two
   hours. `scripts/test-integration.ts`
   removes stale `t3-` namespaces before a workspace's suites start (idle over
   an hour) and fails the run, naming the keys, if any key has no expiry
   afterwards. `bun proof:test-redis` proves the isolation and the
   killed-run cleanup against a throwaway Redis.
   **Test Postgres (ISSUE-238, ADR 0034).** Every run of a workspace's suites
   gets a database of its own, made and migrated by
   `scripts/test-integration.ts` and dropped after the run, so a killed run
   cannot leave rows behind; the next run drops the database of any run whose
   runner is gone. Suites take `TEST_DATABASE_URL` from `requireTestServices`,
   which accepts only that per-run database: `bun test` on a suite file is
   refused. To run one suite, from its workspace:
   `bun --env-file=../../.env ../../scripts/test-integration.ts integration/x.integration.ts`.
   `bun proof:test-postgres` proves the SIGKILL cleanup against this
   checkout's slot.
3. **Browser E2E (`bun test:e2e`)** — Playwright boots the **production**
   server (`e2e/support/server.ts` wrapping `src/server/start.ts`,
   `NODE_ENV=production`) with production-refined configuration. The
   wrapper adds only a loopback TLS edge (a per-run self-signed certificate,
   so the public origin is HTTPS and Secure session cookies work; the
   Chromium projects launch with `--ignore-certificate-errors`, because
   `ignoreHTTPSErrors` alone restarts every request on a new connection and
   a burst of them can drop the page CSS, ISSUE-21) and a
   capture of the outbound Resend call; tokens, users and sessions are made
   by the real handlers, and nothing under `src/` imports the wrapper. Specs
   for account-only pages sign up through those handlers
   (`e2e/support/accounts.ts`); the sign-in journey itself is driven through
   the real `/sign-in` UI (`e2e/journey.e2e.ts`). The suite asserts route shells, metadata titles, security
   headers, correlation IDs, health/readiness, and 404 behavior including
   the closed foundation-proof gate. The driver runs under Node 24; config
   and specs live in `apps/web`. The production-refined configuration runs
   as the `daisy_e2e` login, a member of the `daisy_web` runtime role with
   no grant of its own (ADR 0038), against this checkout's own e2e
   database, never the test database whose row counts integration evidence
   reads (ISSUE-17), and in its own Redis database and namespace:
   `E2E_DATABASE_URL`, `E2E_REDIS_URL` and `E2E_REDIS_NAMESPACE`, which
   `bun slot:up` writes (CI sets them in `e2e.yml`). `bun slot:reset-e2e`
   empties that database back to the baseline. A missing value makes the server refuse to start rather than
   fall back to another checkout's data.
   Dedicated realtime browser proofs run with `bun test:e2e:realtime`
   (Room delivery) and `bun test:e2e:messaging-realtime` (DM and Round-floor delivery).
   Their registered runners select one exact suite under Node 24 and the
   canonical machine-wide limiter. Both use the native slot's actual TLS
   realtime server, shared Redis namespace, configured WSS endpoint, durable
   sessions and canonical authorization. Explicit isolated test policy evidence
   is supplied through the public auth testing seam; production has no default.
   WebSocket events prompt protected HTTP reads. The default Chromium profile
   excludes these two suites. The native CI matrix runs each full Launch,
   generic realtime and Messaging profile on its own worker and derived slot,
   under a 90-minute job cap with fail-fast disabled. Each cohort enforces its
   reporter count and sanitizes/uploads its uniquely named artifacts before any
   unrelated cohort can exhaust a shared budget. The required native gate
   requires success of the entire matrix. Separate output directories preserve
   the profiles' reports and traces; sanitizer failure still refuses upload.
   The Messaging profile uses full Chromium and a local TLS edge to the actual
   LiveKit SFU for Round-floor continuity: prep publishes no media; after prep,
   the same live stream/track objects must survive incoming messages. Its floor
   journey also proves lost-response replay, permit expiry/reconnect, phone unread
   state and retained terminal history.
4. **CI parity** — `bun check` mirrors CI's blocking gates (format, lint,
   policy, invariants, knip, typecheck, unit tests, production build).
   Duplication, evidence, the coverage trend and knip's production pass are
   reports: CI runs them in its non-blocking "Advisory reports" job
   (ADR 0083, ADR 0159). CI additionally runs the
   integration tier (Redis and LiveKit from `infra/compose.yaml`, the same
   memory-only Redis and dev-key SFU every slot uses) and the browser tier in the
   dedicated `e2e.yml` workflow (one E2E owner; `bun evidence`
   fails if a second workflow also runs `test:e2e`). `bun verify` runs those additional gates locally and also applies
   the committed migrations twice to `TEST_DATABASE_URL` to prove reruns are
   idempotent.
   - **Stage logs.** `bun verify` streams each stage's stdout and stderr,
     interleaved, into `verify-logs/<stage>.log` as they are written, and
     prints the last 40 lines of any stage that fails, so a failure is never
     reported without its cause.
   - **Failed browser runs.** Playwright empties `apps/web/test-results` at
     the start of every run, so when the e2e stage fails, `bun verify` copies
     that folder to `verify-logs/e2e-failures/<UTC time>-<commit>/` and names
     the copy in the e2e gate's detail. It holds each failed test's trace,
     screenshot and video (`retain-on-failure`) and the production server's
     and realtime's logs (`server-<port>.log`, `realtime-<port>.log`). No
     later run writes there; delete old folders by hand.
   - **Docs-only diffs.** For a diff against `origin/main` (untracked files
     included) that touches only Markdown under `docs/`, ADRs included, it
     skips the browser tier and reports
     `SKIP e2e: skipped: documentation-only diff (N files)`.
   - **Machine-wide heavy queue.** Browser runs share the one queue that
     every heavy root and `apps/web` script uses: `scripts/heavy.ts` admits
     `DAISY_HEAVY_CONCURRENCY` runs (default 1) across every checkout on the
     machine, with one slot directory for all of them
     (`/tmp/daisy-heavy-slots`, or `DAISY_HEAVY_LOCK_DIR`). Runs beyond it
     print each holder's pid, command and age (again only when the holders
     change) and wait instead of saturating the CPU. Every claim carries a
     wall-clock deadline (`DAISY_HEAVY_TIMEOUT_MINUTES`, default 45, dev
     servers included): at it the holder terminates its command's process
     tree and releases the slot with a message, and a holder still alive a
     minute past its deadline is terminated by the first queued run. A
     command whose ancestor process holds a slot (`bun verify` → `test:e2e` →
     Playwright, or the dedicated room-launch and realtime runners) runs
     inside that slot instead of queueing behind it. Browser runs have no
     separate pool: a build, typecheck or test suite beside a browser run
     overloads the machine as much as a second browser run does.
   - **Lint timeout.** `eslint.config.test.ts` shares one ESLint instance and
     runs with `--timeout 180000`. The first typed lint took 5.7 s at load 56,
     and Bun's fixed 5 s default failed it.

### Release qualification (`bun test:e2e:qualify`)

The single-run `test:e2e` in the main push workflow proves the suite passes
once; it is not release proof by itself. Before opening a release PR (or as a
manual/scheduled job, never as a required PR check), run `bun test:e2e:qualify`. It
runs the complete Playwright suite three consecutive times with retries
disabled (the standing config), saves each run's JSON report under
`apps/web/qualification-results/run-{1,2,3}.json` plus a `summary.json` —
deliberately outside `apps/web/test-results`, which Playwright clears at
the start of every invocation and would otherwise erase each prior run's
report before the next one starts — and fails if any of the three runs has
a failure or an empty test selection.
A retry-pass or a single green run is not this gate; all three outcomes are
retained as artifacts. Each pass also retains the Watch fixture publisher's
failure diagnostics before the next run replaces the server log.

The manual Browser E2E job reserves 180 minutes for setup, all three complete
passes and artifact retention (ISSUE-1501). The qualification step has a
165-minute deadline so artifact processing can follow it. The hosted step
also sets the browser command's heavy-queue deadline to 165 minutes, so the
local 45-minute default cannot stop a pass before its report is written.
Run 44896579773
completed its first two 612-test passes in 32 and 42 minutes and reached the
third pass before the previous 120-minute job deadline. The qualification contract
requires the full inventory with zero retries and the configured per-test
deadlines. The single-run push and PR jobs have a 25-minute limit.

### Multi-instance load and outage proof (AUTH-6.7)

Cross-instance correctness (shared sessions, passkey challenges, one-time
token consumption, username uniqueness) and outage/restart recovery
(instance restart, database outage, Redis outage, Resend timeout) are
deterministic proofs in the integration tier:
`apps/web/integration/auth-cross-instance.integration.ts` and
`apps/web/integration/auth-outage-recovery.integration.ts` (the latter uses
`fault-proxy.ts`, a pausable TCP relay standing in for the shared local
stack, which ADR 0034 forbids stopping or reconfiguring). Throughput,
latency and the shipped 80/10/10 workload mix are proven separately by
`apps/web/scripts/auth-load/` — two real production instances behind one
shared TLS edge, run manually or by an operator, never part of `bun check`
or `bun verify` (it needs a production build and takes minutes to hours
depending on the requested duration). See its README for local usage and
the staging go-ahead gate.

## Suite wiring (`bun evidence`)

A suite that nothing invokes is indistinguishable from a suite that does
not exist — PageSpace lost entire tiers this way. `bun evidence` (a
report in CI's advisory job) is the live audit:

- Every `*.test.ts` and `*.test.tsx` must sit in a claimed location: a
  workspace's `src/` (`bun test src`, the unit tier), root `scripts/`
  (`bun test scripts`, the root-script tier), or the root eslint config
  test (`bun lint`). Anything else is an ORPHAN_SUITE.
- Every `integration/` suite must be run by its workspace's
  `test:integration` script (the discovery runner claims the whole folder)
  and must import `requireTestServices` from `@daisy/config` and call it on
  `process.env` in a top-level statement (`requireTestServices(process.env);`
  or `const … = requireTestServices(process.env);`). It **throws** when
  `TEST_DATABASE_URL` (ending in `_test`) or `TEST_REDIS_URL` is missing, so
  the file fails instead of skipping. The gate reads the parsed import and
  call, not text: a hand-written guard, a mention in a comment, a call
  deferred into a test body, or one behind an `if`, a `try`, a short-circuit
  or an optional call is GUARD_MISSING.
- Every `*.e2e.ts` is claimed by the Playwright config, and exactly one
  workflow runs `test:e2e`.
- `bun test src` globs only `*.test.ts(x)`, and Playwright matches only
  `*.e2e.ts` under `apps/web/e2e/`. A `*.integration.ts(x)` or
  `*.e2e.ts(x)` under `src/`, and any `*.e2e.tsx`, is recognized as a
  suite but executed by no runner, so it fails as ORPHAN_SUITE.
- The `knip`, `policy`, `duplication`, `invariants`, `evidence`, and `migrations:check` commands must
  appear in `ci.yml`, so deleting a job is flagged instead of silently
  retiring a gate or a report. `bun evidence` itself is a report (ADR 0083).
- `bun policy` scans repository-owned source for direct UUID generation and UUID
  contracts. Only exact, documented entries in `policy/exceptions.json` can
  allow framework, tooling, migration, or integration-isolation uses. Every
  exception must link an existing ADR and include a future-or-today ISO
  `reviewBy` date; missing, expired, duplicate, or nonexistent-path entries
  fail the gate.

## Rules

- **TDD.** Write the failing test first (red), make it pass (green), then
  refactor. New behavior lands with its tests in the same change. Never
  skip, disable or weaken a test to get green; a flaky test is a bug.
- **RITEway format.** Tests import `describe`, `test`, `assert` and
  `setupRitewayBun` from `riteway/bun` (9.3.0, the Bun-native entry point),
  call `setupRitewayBun()` once per file, and assert value contracts with
  `assert({ given, should, actual, expected })`. An expected `AppError` is
  asserted with `assertRejects({ given, should, actual, code })` from
  `@daisy/errors/testing`, which checks the factory-minted code (and
  `invariantId`) of a throw or a rejection, so a stray `TypeError` fails;
  `rejectionOf` reports the same outcome as a value. Other exception paths
  use `bun:test`'s `toThrow(message)` or the exact error, never a bare
  `.toThrow()` (ESLint rejects one). `scripts/check-boundaries.ts` (in
  `bun lint`) reserves `@daisy/*/testing`, `*.test-support` and
  `test-support/` imports for suites, `integration/`, `e2e/` and test
  support. Schema
  tests assert the parsed value or the issue paths, not a `.success`
  boolean. `given`/`should` read as a specification sentence:
  when the assertion fails, its message is the bug report.
- **Dead code.** `bun run knip` fails a PR on unused files, exports and
  dependencies (ADR 0013, ADR 0159). A script started by path is an entry in
  `knip.jsonc`, with a comment saying what starts it; keep its ignores
  limited to genuine implicit uses. `bun run knip:production` is required in
  CI and `bun check`. It fails when an `apps/web` production module has no
  deployed reader. Delete dead modules, keep fixtures in test support, and
  declare foundations awaiting an approved reader in
  `policy/planned-readers.json` (ADR 0057).
- **Duplication.** `bun run duplication` reports copy-pasted blocks not in
  `.jscpd-baseline.json`, and copy-pasted test blocks not in
  `.jscpd-tests-baseline.json` (tests have their own scan and baseline). It
  is a report, not a gate: consolidate what it finds during the review
  loop's `/simplify` pass by extracting the shared function, component or data
  table into the owning module. Never raise `minTokens`, add an ignore, or
  re-baseline to quiet it (ADR 0026, ADR 0083).
- **Generated inputs.** A property over generated inputs uses fast-check
  through `@daisy/seeded-random/testing` (ADR 0164): `seededCheck` for an
  arbitrary, `seededDraws` for an input built from draws, `seededWalk` for a
  walk over the moves each state allows. Each run has a fixed seed and
  reports its shrunk failure. The round engine's oracle,
  `scripts/round-oracle.test.ts`, walks the public runtime in every format.
  The bot's walks (`round-bots/bot-walks.test.ts`) and its corpus
  (`round-bots/bot-corpus.test.ts`, logs under `round-bots/corpus/`,
  rewritten only by `GOLDEN_UPDATE=1`) drive the real speaker and publisher
  at the bot's edge; `bun bots:sabotage` shows which net catches each named
  mutation (ADR 0920).
- **Size and complexity.** `bun metrics` reports each file's size, churn and
  complexity. They are not lint rules: `bun lint` prints errors only, so a
  line of its output is always something to fix.
- Tests are deterministic: inject clocks/IDs; never sleep-and-hope; no
  cross-test shared state; a unit test drives timed code on `virtualClock`
  from `@daisy/clock/testing`, and `test-time/no-real-sleep` fails a timed
  `Bun.sleep`, `setTimeout` or `setInterval` in one (ADR 0164); use deterministic unit IDs and CSPRNG isolation IDs
  only in real-service integration tests; clean only records you created.
  The runner enforces it: `scripts/test-integration.ts` counts every table
  in the run's database before and after a workspace's run and fails the
  run, naming the table, when any table ends with more rows than it started
  with. Leaked rows pile up run over run and slow every later run until a
  hook times out (ISSUE-192). `createTestApp` removes its accounts, its
  Redis namespace (one `UNLINK` per `SCAN` page) and every delivery,
  webhook-event and suppression row keyed by its mailbox's message ids.
  Wait on the state under test, never a timing window: fire a Redis expiry
  with `PEXPIREAT` (the redis `withRedis` fixture's `expireNow`) instead of
  waiting out a TTL, read lease scores against the Redis server clock,
  resolve on the LISTEN callback, and release a lock holder once
  `pg_locks` shows the waiter. An expiry Better Auth stamps is read as
  `expires_at - created_at` from the row, not against the runner's clock.
- Integration tests read `TEST_DATABASE_URL` (must end in `_test`) and
  `TEST_REDIS_URL`; never point them at development or production data.
  Missing services hard-fail (`throw`), never skip.
- No test skips, `console` noise, or relaxed strictness to force green.
  Flaky tests are bugs.
- New domain behavior lands with engine tests first; new durable behavior
  lands with an integration test through the application operation, not by
  mocking the database.
- The web integration suites share one fixture module,
  `apps/web/integration/fixtures.ts`: the test environment, the app, the
  accounts a suite creates (`fixtureEmail`), their cleanup (`removeAccount`,
  keyed by email and user id) and their row counts (`counts`). Every suite
  builds its own app with its `createTestApp`: `createApp` over the test
  services with its own validated environment, Redis namespace, mailbox
  `fetch`, log output and client addresses, and `routes(composition)`, which
  builds one feature's handlers on that app (`composer`,
  `src/server/composition.test-support.ts`). Suites share one `bun test` process, so a
  test never writes `process.env` or `globalThis` (ESLint refuses it) and
  passes regardless of which suites ran first. Mounted-route auth suites
  (`auth-*.integration.ts`) drive the real `/api/auth/[...all]`,
  `/auth/confirm` and `/api/webhooks/resend` handlers against real PostgreSQL
  and Redis. Only the outbound mail transport is replaced (the suite's
  mailbox captures the production Resend sender's HTTP call); tokens, users,
  sessions, limits and cookies are all real. Concurrency claims use real
  simultaneous requests, and every safeguard has a sabotage control recorded in
  the PR (remove it → the named test fails).
- Auth work follows route gate → Principal resolution → authorization → atomic
  rate limit. A limiter outage must use the operation's documented safe failure
  behavior; tests must cover the outage path before route activation.
- Playwright config env demonstrates the full production-refined
  configuration; keep it that way so e2e failures catch config regressions.
- The admin HTTPS browser fixture requires system OpenSSL on `PATH` to
  generate its ephemeral localhost certificate. `scripts/ci-browsers.sh`
  explicitly installs it on CI; local runners must provide it too. Missing
  OpenSSL fails certificate generation before the proxy starts listening.
  Knip declares this real Playwright subprocess as an admin entry and models
  only its external `openssl` binary with workspace-scoped `ignoreBinaries`;
  file, export and JavaScript dependency analysis remain enabled (ISSUE-874).

### Cross-browser and accessibility coverage (AUTH-6.6)

`chromium` runs the whole functional suite (dashboard chrome, theme, CSP,
foundation proof, auth) and stays the primary CI project. Cross-browser and
mobile-layout parity is scoped to the auth journeys the spec requires
("the supported magic-link/account journeys"), not the whole app:
`chromium-mobile`, `firefox`, `webkit` and `webkit-mobile` testMatch only
`AUTH_JOURNEY_SPECS` (journey, onboarding, form-transport, passkey-lifecycle,
accessibility, auth-routes)
in `apps/web/playwright.config.ts`, plus `passkey-autofill.e2e.ts` for
`chromium-mobile`. CDP WebAuthn (the virtual authenticator
behind every passkey ceremony) is Chromium-only, so
`passkey-lifecycle.e2e.ts` is additionally excluded from every non-Chromium
project; a spec that needs a Chromium-only WebAuthn capability belongs in
that file or `passkey-autofill.e2e.ts`, not in `journey.e2e.ts`. The
sign-in page arms passkey autofill (conditional mediation). Chromium's
virtual authenticator answers that request with no pick, so button specs
either call `withoutPasskeyAutofill` or hold user presence
(`setPresence(false)` in `e2e/support/webauthn.ts`) while autofill arms,
releasing it only for the button's own request. A request sent while
presence is held never completes, even after presence returns. The same
behaviour makes `passkey-autofill.e2e.ts` the autofill proof in both
Chromium projects. `apps/web/e2e/accessibility.e2e.ts` runs
`@axe-core/playwright` against every auth screen (sign-in idle/pending,
onboarding, the passkey offer in both themes, settings/security, an expired
link), asserting zero
serious/critical findings, plus keyboard-only navigation, a live-region
assertion and a 200%-effective-zoom reflow check (halving the viewport, the
standard technique since Playwright has no native browser-zoom control).
Real-device rows (Safari/iOS, Chrome/Android, a roaming security key) are
owner-recorded pre-release evidence, never emulated.

The launch loop (LAUNCH-12) is scanned beyond auth, inside the journeys that
already reach each screen, so no Round is played only to scan it: Room
sign-up (`room-sign-up`), the Lobby, a Room and its seat taken from the
keyboard (`launch-loop-accessibility`), the debater's room in prep, a speech
with points open, cross-examination and after a forfeit
(`round-commands`), the judging window and the result (`mvp-journey`),
Round analysis and its upgrade panel (`round-analysis`), billing and a
Room's locked features (`billing-native`, `billing-locked`), Pricing, and
Messages with a request and a conversation (`launch-loop-accessibility`,
`dm-consent`). A state that lasts seconds (a point offered or held) is
proven by what the room says (`e2e/support/round-voice.ts` reads the
`RoundAnnouncer` region) and its roles, not by a scan that can outlast it.
`launch-loop-accessibility.e2e.ts` also checks the roundless screens at 200
percent effective zoom (640 px) and, with reduced motion emulated, that no
animation or transition is still running after a hover.

## Styling safeguards and visual parity

Styling is token-locked Tailwind v4 (ADR 0028). Every rule fails
`bun check`, and each has a negative fixture proving it fires:

- **Lint** (`eslint-plugin-better-tailwindcss`, fixtures in
  `eslint.config.test.ts`): arbitrary values and properties (`[` in a
  class), unknown or default-theme classes, conflicting classes, duplicate
  classes, `dark:` and `scheme-*` variants.
- **Format**: `prettier-plugin-tailwindcss` sorts classes, so
  `bun format:check` fails on an unsorted class list.
- **Repository gate** (`scripts/check-styling.ts`): no `*.module.css` and no
  `tailwind.config.*` file anywhere.
- **Policy** (`bun policy`): no inline `style` attribute or `<style>`
  element in TSX and no silenced Tailwind lint rule, unless a registry
  exception links an ADR.
- **Theme** (`apps/web/src/app/theme.test.ts`): compiles the real
  `globals.css` and proves default utilities generate no CSS while token
  utilities resolve through the custom properties.

### Visual parity

`apps/web/e2e/visual.e2e.ts` is a stable core of 16 full-page baselines in
`apps/web/e2e/visual-baselines/` (ADR 0073): the signed-out dashboard (the
app shell frame) and settings, the WAIT-4.6 age step, and the AUTH-4.7
sign-in and email-change confirm pages. A surface keeps a baseline only when it rarely changes on
purpose and a purely visual regression there would matter; surfaces under
active design have none. Baselines are Linux-only: fonts render
differently elsewhere. CI runs on Linux natively, on every PR, main push and
nightly run. On any other host the
`visual` Playwright project is excluded until a Linux browser is provided:

```sh
bun visual:server                     # Linux Playwright image, port 43400
PW_WS_ENDPOINT=ws://127.0.0.1:43400/ bun test:e2e
```

To rebaseline after an intended visual change, run
`gh workflow run rebaseline-visuals.yml -f target=<pr number or branch>`: it
renders the visual project with `--update-snapshots` on the E2E runner image
and commits only changed baselines to that same-repository branch (never a
fork or `main`).

What that does to checks: the commit is a new PR head, so every check from the
previous head stops counting and every required check runs again from zero.
GitHub holds a workflow token's `pull_request` runs for approval, so the
workflow's `Start CI and Browser E2E on the rebaselined head` job approves the
CI run and the Browser E2E run at exactly that commit; nobody clicks anything
or pushes anything. If that job fails, a run stays waiting: rerun the job alone
with `gh run rerun <run id> --failed`. A pull
request with a merge conflict gets no CI run until the conflict is resolved. Reviews also attach to the old
head, so rebaseline before reviewers start, and pull before you commit again.

Review the image diff on the PR. `bun visual:server` runs `scripts/visual-server.ts`,
which takes the image tag and run-server version from the web app's exact
`@playwright/test` pin, so they always match. The command lives in a script
because Bun rewrites `npx` in a `package.json` script to `bun x`, which the
image lacks (ISSUE-92).

## UI component tests

UI under `apps/web/src/ui/` is Tier 1: tests sit next to the component as
`<name>.test.tsx`. `bun test src` runs them, and `bun evidence` counts them
in the unit tier and orphan-checks them like any `*.test.ts` suite.

A component test reads what it rendered by role and accessible name, the
way assistive technology reads it ([ADR 0919](../decisions/0919-client-drivers-and-role-queries.md)).
`renderAccessible(node)` from `apps/web/src/test-support/rendered/accessible.ts`
server-renders an element and answers `get(role, name?, states?)` (one
element; none or several throws), `has`, `count`, `names(role)`,
`text(role, name)`, `attribute(role, name, attr)`, `within(role, name)` and
`textContent()`. `accessibleWithin(element)` reads a mounted container the
same way. Ask for the role a reader meets (`button`, `link`, `dialog`,
`status`, `alert`, `heading` with `{ level }`, `region`, `navigation`) and
its exact name; states (`pressed`, `checked`, `expanded`, `current`,
`selected`, `hidden: true`) narrow it. A name that matches two elements is
a defect in the page or the test: scope with `within`, never loosen the
name to dodge it.

Test code never holds rendered HTML as a string: `rendered-markup/through-roles`
refuses `react-dom/server` and `react-dom/static` by any spelling and reads
of `innerHTML` or `outerHTML` in tests and test support. A test whose
subject is the markup itself (a design-system class contract, decorative
SVG geometry, responsive visibility classes, a head tag, the document
shell) lives in `apps/web/src/markup-contracts/`, says why in its header,
and reads HTML through `renderMarkup` from `test-support/rendered/markup.ts`.

For asynchronous client lifecycles that need mounted React, use
`ui/test-support/browser-client.test-support.ts`: it bundles the real client
into an isolated VM with its own `happy-dom` window and React root. Inject
fetch, timers and other resources into that realm (the window timers of
`virtualBrowserTime` from `ui/test-support/virtual-browser-time.test-support.ts`
run them on a virtual clock); never replace the test runner's globals. Use
React `act`, unmount the root and dispose the window in `finally`. This
narrow harness proves request/effect ordering, cleanup and DOM state
changes. It does not prove native focus, layout, popovers, selection, CSP
or browser behavior; those still need the real browser journeys below.

A client state machine is a driver (`<name>-driver.ts`: no React, no DOM
global, ports as arguments, `readSnapshot`/`subscribe`/`dispose`), tested
without a DOM on `@daisy/clock/testing`'s virtual clock with
`virtualBrowserTime(clock).scheduler` as its timers. Its view's behaviour is
pinned through the view's public surface in the mounted realm before a
rewrite, and those tests pass before and after it.

- Styling is Tailwind utilities written in the markup (ADR 0028). Variant
  props (button variant, badge tone, avatar size, tile tint, presence) are
  pure functions from props to a class string in `<name>-class.ts`; test
  them with RITEway by asserting the literal classes for every variant. Do
  not assert on stylesheet text.
- Store-driven components read the store of the `UiStoreProvider` above
  them. Render them with `renderInStore` (`ui/test-support/render-in-store.ts`,
  which answers an accessible view), or under a provider given
  `initialState`: each render gets its own store,
  so no test depends on another's state.
- `next/link`, `next/image`, and `usePathname` render under plain
  `react-dom/server` (`usePathname` returns `null`).
- **The `.render.tsx` split.** When a component needs client hooks or the
  store but its markup deserves direct tests, split it: `<name>.tsx` is the
  `'use client'` shell that reads hooks and passes plain props and void
  callbacks; `<name>.render.tsx` exports a pure `render<Name>(props)`
  function with no hooks. The pure half gets the unit tests
  (`<name>.render.test.tsx`), including callbacks, which can be invoked
  straight off the returned element's props. `nav-item` and `search-input`
  are the examples. Do not split components that render fine as-is.
- **Effect extraction.** `useEffect` never runs under `react-dom/server`, so
  a component whose only work is an effect keeps a thin shell and moves the
  write into a pure function that takes its DOM target as a parameter; the
  test passes a plain recording object. When the side effects need an
  order, put them in a controller that takes them as injected functions.
  `ui/theme/apply-theme.ts` and `ui/theme/theme-controller.ts` (used by
  `theme-provider.tsx`) are the example.

### Page creation and stall evidence (ISSUE-253, ISSUE-277, ISSUE-279, ISSUE-282, ISSUE-284)

Every spec imports `test` from `apps/web/e2e/support/fixtures.ts`, and every
page, the test's own and any second device or tab, opens through its
`openPage(context, purpose)`. ESLint rejects Playwright's own `test` (by
name, namespace, default, re-export or dynamic import) and any direct
`newPage` outside that module. `openPage` bounds page creation at 15 s, so a
browser that never answers fails by name instead of as a bare 30 s test
timeout. Before it throws, it writes `stall-evidence.log` to the test's
output folder within a 3 s budget (a process listing or log read that does
not finish in time is cut and says so, ISSUE-282), naming the layer that
stopped:

- **browser**: Playwright sent the page-creation command
  (`Target.createTarget`, `Playwright.createPage` or `Browser.newPage`) and
  the browser never answered it, never attached the new page, or never
  answered a command to the new page's own session (the one its attach
  event opened). Another page's command still in flight never counts
  (ISSUE-284). The log lists what the browser still answered meanwhile;
- **driver**: Playwright's own event loop stalled for a second or more (the
  bound's timer fired late), so it could not read an answer, or every
  command was answered and `newPage` still did not resolve;
- our **server**'s event loop in the same window: `e2e/support/server.ts`
  logs one `e2e.event_loop` sample a second to `server-<port>.log`, and a
  starved or stopped server writes none.

The log also carries the protocol messages in the window, up to the moment
the bound fired and tagged by session, the host's load,
the worker's browser processes with their scheduler state (`T` is stopped)
and the server log's lines for the window. A failed test also keeps
`protocol.log`, its protocol traffic reduced to direction, id, method and
session handles (never parameters, so no cookie or credential).
`e2e/stall-evidence.e2e.ts` proves each verdict live: it freezes the browser
with `SIGSTOP`, starves the driver, and starves the capture itself (a
process listing that never returns), and each must be named within its
budget.

### Known limits of the browser harness

- The page-creation stall of ISSUE-233 and ISSUE-243 (about 1 in 600 page
  setups in the heavy suites under load, 0 in 5,000 bare setups in review)
  is not reproduced on demand, and its cause is unverified. One capture
  exists (ISSUE-233): the new page's session never answered while the
  browser session did. Protocol traffic cannot tell a renderer that never
  started from one that hung or a stalled helper process. Each further stall
  leaves `stall-evidence.log`; under DEC-75, clean CI runs at the final
  candidate decide.
- The host line's `os.freemem` excludes inactive and cached memory on
  macOS, so a figure of about 130 MiB there is routine, not memory pressure.
- The protocol capture reads the `debug` instance playwright-core exports
  as `playwright-core/lib/utilsBundle`, an untyped export. `playwright-core`
  is pinned to the same version as `@playwright/test`; an upgrade must keep
  `stall-evidence.e2e.ts` green, which fails if the capture records nothing.
- While a test runs, the fixture owns the `pw:protocol` namespace;
  `DEBUG=pw:protocol` still prints, and other `pw:*` namespaces are untouched.
- The server evidence covers the web process (app, TLS edge and mail
  capture); `apps/realtime` is not sampled, since no page creation reaches it.

## Test file naming

New packages name their suite `src/index.test.ts`. Existing subject-named
suites (`errors.test.ts`, `protocol.test.ts`, `auth.test.ts`,
`engine.test.ts`) stay as they are; do not rename them. App and UI tests are
named after the file they specify.

## CI Artifacts

The Browser E2E workflow uploads `apps/web/test-results` and
`apps/web/playwright-report` after each non-cancelled run. On failures these
contain screenshots, videos, traces, the HTML report, and the production
server's structured `server-<port>.log` (one per app port); server logs run at `info` level so request
IDs can be correlated with browser failures without rerunning CI.
`scripts/e2e-artifact-sanitizer.ts` redacts tokens, cookies, placeholder
secrets and any PEM private key before upload. The e2e server keeps its TLS
edge key out of `test-results` altogether: it is created in a private
temporary directory and deleted once loaded (ISSUE-78).

For a PR review bundle, dispatch **Browser E2E** on the PR branch with
`review_spec` set to one Chromium spec relative to `apps/web`, for example
`e2e/pricing.e2e.ts`. The run records video, trace and screenshots from the
isolated fixture stack and uploads the sanitized bundle for seven days.
Attach it to the PR with `bun review:evidence <pr-number> <run-id>`. The
command checks the run's commit against the current PR head and posts a
bundle only when the latest workflow attempt uploaded it. The comment
identifies the captured spec, exact commit, producing attempt, and browser and workflow results.
For Prep sidebar review, select `e2e/prep-sidebar.e2e.ts`: it reuses the
same saved-setting assertions as the native document-manager journey without
starting a Room. Targeted review dispatches skip the unrelated admin/native
suites; normal PR qualification still runs them. The evidence command reads
the selected spec from the downloaded sanitized bundle, never from a supplied
label. Native-only specs remain outside this standard-browser capture route.
The review dispatch reports
the **Browser review evidence** check.

## CI task caching

Static CI jobs and both browser builds restore `.turbo/cache` using the local
`turbo-cache` composite action. It pins `actions/cache` **4.2.4** to commit
`0400d5f644dc74513175e3cd8d07132dd4860809`. The archive key separates OS,
architecture, Bun/lockfile, job profile, commit, run and attempt. Restore falls
back within the same platform/lockfile/profile; Turbo then validates each
content-addressed task hash against its source, dependencies and environment.
Only task outputs and logs are archived, never `.env`, credentials or service
state. Infrastructure and browser test results are always executed fresh.

Only successful task steps save, and only for main pushes or pull requests
whose head repository is this repository. Branch pushes without a PR start no
CI (ADR 0083), so they save nothing. No privileged token or scope override is
used. Fork PRs and manual dispatches may
restore but never save through this action. GitHub also scopes PR caches to
their merge ref: main cannot restore a PR cache. No `pull_request_target` job
executes PR code or publishes its outputs into a main cache.

`NODE_ENV` affects every task hash. `APP_VERSION` and `GIT_COMMIT` affect build
hashes, so a changed runtime build identity cannot replay a different build;
they do not invalidate typechecking and unit tests. Build reuse across commits
therefore remains conservative. Changing `turbo-v1` in the action invalidates
all archives. The explicit `cacheDir` keeps linked-worktree task archives in
their own checkout (Turbo otherwise shares the main worktree cache). Root
runner scripts, operational policy, deployment files, infra, workflow and
environment inputs are global dependencies: changing a root file consumed by
a workspace test cannot replay an earlier pass. Task-cache hits remain visible in Turbo's job log and are cached
evidence; the root build-isolation scan still runs after a restored build.

References read before configuration:
[cache action 4.2.4](https://github.com/actions/cache/tree/v4.2.4),
[GitHub cache scope](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching),
and [Turbo 2.11.2 configuration](https://github.com/vercel/turborepo/blob/v2.11.2/apps/docs/content/docs/reference/configuration.mdx).

### One quick check per PR push and the browser tier

CI runs the quick check (`bun check:affected`) once per PR or main push (a
branch push without a PR runs no CI), as a reusable
workflow called from `ci.yml` alone (ADR 0083). The quick check owns:

- format and lint;
- boundaries and styling;
- root script tests, on every change: they hold repository-wide facts (the
  round oracle, the start-up gate, the workflows' shapes), so no change is
  outside them;
- turbo typecheck and unit tests.

Lint, typecheck and unit tests run affected on PRs, and full on main pushes,
merge groups and the nightly schedule. The CI matrix behind it runs only `policy`, `invariants`
and `build`, beside the image, audit, migration and Infrastructure contracts
jobs. CI gate requires every one of them.

`gh workflow run quick-check.yml -f ref=<branch>` checks a ref on demand:

- A trusted read-only job resolves the ref before checkout.
- A separate job publishes `Quick check (dispatched)` on that exact SHA.
- The publishing job executes no candidate code and alone has checks-write
  permission.

Main, scheduled and manual runs use unique per-run concurrency
groups and never cancel each other. Only a superseded run of the same PR is
cancelled.

`check:affected` uses the merge base, includes deletions in graph
selection, and excludes missing paths from file CLIs. Turbo's affected
typecheck graph selects whole workspace directories for ESLint, including
reverse dependents, because imported types can change type-aware lint in
consumers. These inputs fan out to every workspace:

- root configuration;
- lockfiles;
- unknown non-document root inputs;
- every `globalDependencies` pattern in `turbo.json`.

Architecture and styling checks stay repository-wide. `--full` forces full
static and unit checks even when HEAD equals the base.

The browser workflow runs no quick check of its own, so a lint failure never
cascades into browser reds.

- **When it runs.** `e2e.yml` runs on every PR, on main pushes, nightly on
  main, and on manual dispatch. `Playwright E2E` and
  `Isolated Room Launch E2E` are required checks beside CI gate
  ([ADR 0159](../decisions/0159-signals-that-gate.md)). A newer push to a PR
  replaces its run in progress. A manual dispatch
  (`gh workflow run e2e.yml --ref <branch>`) runs the three-run release
  qualification below on every project plus Isolated Room Launch. A red run
  on main gets an owner at once, who fixes forward or reverts, and nothing
  else merges until it is green.
- **Projects.** `e2e.yml` passes `--project=chromium --project=visual` on PRs
  and main pushes, so a PR that moves a baseline fails before it merges
  (ISSUE-1617); rebaseline it on the PR as under "Visual parity". The
  nightly scheduled run on main runs every project
  (chromium, chromium-mobile, firefox, webkit, webkit-mobile and visual) and
  posts a failure to the drive's Incidents channel.
- **Isolated Room Launch.** Every run executes it in full, as five shards
  (`launch-1` to `launch-5`), each on its own machine, slot and stack. The
  shards are cut by `PWTEST_SHARD_WEIGHTS` in `e2e.yml`, test counts chosen
  from measured test minutes; re-measure them when a Launch file or test is
  added. The weights must add up to the suite's test count, which
  `scripts/browser-gates.test.ts` pins: weights one short move every shard
  boundary by a test, so a journey that ran warm becomes a shard's first and
  pays the server's and the browser's cold start (FAST-11).
- **Outages of Daisy's own services.** `service-outage.e2e.ts` runs on the
  Launch harness on every PR: web, realtime and the capture worker are
  SIGKILLed mid-Round (`kill-web`, `kill-realtime`, `kill-capture` on the
  control socket) and started again, and Redis is severed, stalled and
  emptied through a relay the harness owns (`sever-redis`, `stall-redis`,
  `restore-redis`, `flush-redis`). The Round must be held and resumed (web)
  or untouched (realtime, Redis, capture). The database case is an
  integration suite, `apps/web/integration/round-control-outage.integration.ts`,
  through `fault-proxy.ts`; that a capture outage is the platform's loss is
  `packages/db/integration/capture-coverage.integration.ts`. The owner's staging drills are
  [failure drills](../operations/failure-drills.md).
- **Drills.** The nightly run adds three cohorts on the Launch harness: node
  kill (`bun drill:node-kill`, disposable local nodes), first word
  (`bun drill:first-word`, on the local OpenRouter stub) and bot Freestyle
  (`bun drill:bot-freestyle`, real OpenRouter, points of information on with
  `bot-interjections` granted, ADR 0950). The two speech drills voice
  their human speakers with espeak-ng (`brew install espeak-ng` on macOS).
  Bot Freestyle runs only when the repository secret `E2E_OPENROUTER_API_KEY`
  is set; without it the job passes and reports "not run: no key".
- **Spec selection.** A native spec runs only in the Isolated Room Launch job:
  name it in both `testMatch` in `apps/web/e2e/support/room-launch-config.ts`
  and the chromium `testIgnore` in `apps/web/playwright.config.ts`. That
  `testIgnore` also holds the specs with their own configs (analytics,
  billing and realtime) and `visual`. Every other discovered
  `apps/web/e2e/*.e2e.ts` runs in the ordinary browser job. The zero-discovery,
  skipped-test and retry guards stay enforced.
- **Billing journey.** `bun run --cwd apps/web test:e2e:billing`
  (`playwright.billing.config.ts`, a step of the browser job) starts the
  production server in launch configuration with Stripe answered by the
  Stripe test world, which the billing integration suites share
  ([billing native](../operations/billing-native.md#money-journey-qualification-launch-4)).

### Isolated integration shards (ISSUE-869)

CI's Infrastructure contracts matrix runs four workers on separate GitHub
runners, each provisioning its own PostgreSQL, Redis, LiveKit, clamd and
ClickHouse services. `DAISY_INTEGRATION_SHARD=INDEX/COUNT` selects a partition
of every workspace's discovered suites; Turbo explicitly forwards this value
and `DAISY_INTEGRATION_RECEIPTS`. Each workspace partitions its complete
inventory deterministically, longest estimated suites first, placing each on
the least-loaded shard. No test is excluded. Files still run with
`--parallel=1`, and Turbo still runs workspaces with `--concurrency=1`.

`scripts/integration-timings.json` records, per suite, the median across its
source CI runs of the sum of passing test durations. These are scheduling
estimates, not performance promises or cached test evidence: setup/teardown
is not fully represented. New suites receive a 1000 ms weight, and stale
entries cannot add or remove suites. When the shards drift apart (compare the
`test-integration: <workspace> shard N/4: K suites, M ms` lines), refresh from
recent successful main runs with
`bun scripts/refresh-integration-timings.ts <run-id>...`, which records the
source run URLs, and review the data diff. Each workspace partitions on its own,
so every one-suite workspace lands on shard 1; it runs about a minute and a
half longer than the others.

Without a shard selector, the runner executes the complete local inventory
or the explicitly named suites exactly as before. Invalid selectors and
combining sharding with any test arguments fail before service access.
A valid empty partition reports zero selected and does not open services;
an empty discovered workspace still fails. Do not launch parallel shards
against one local slot: the Redis hygiene checks inspect that slot's entire
test database. Local heavy admission remains unchanged.

Successful runners emit receipts containing only workspace/suite paths,
shard identity and elapsed milliseconds, after database teardown and all
row/Redis/liveness checks succeed. Empty partitions also emit a receipt.
CI uploads these in per-shard artifacts retained for seven days. The
coverage job reads only this workflow run's artifacts and independently
requires all four receipts per discovered integration workspace, with an
exact, disjoint union of the current suite inventory. Missing, malformed,
duplicate or incomplete receipts fail. Both the matrix and coverage job
are required by CI gate; failure, cancellation or skipping cannot pass.
Matrix fail-fast is disabled so other workers finish their evidence.

Compare wall-clock latency and aggregate runner time, including repeated
service startup and coverage verification, rather than claiming a fourfold
speedup from worker count. The historical single-worker baseline integration
step took 614 seconds; its whole Infrastructure contracts job took 675
seconds. Shard summaries report execution duration and exit status; Actions
job timestamps include setup and artifact overhead. The full unsplit local
run remains available for diagnosing order-dependent failures.

### Bounded CI ffmpeg preparation (ISSUE-1356)

Each Infrastructure contracts worker runs `scripts/ci-ffmpeg.ts` as root before
migrations or tests. The first workflow command reads `/proc/uptime`; the helper
uses the same boot-relative clock for every phase, including sudo/Bun startup.
The fixed work deadline is launch +230 seconds; TERM grace and bounded group
quiescence/reaping end by +236 seconds. The four-minute step deadline includes
reporting, and the job still has twenty minutes.

Update and authenticated download-only share an 80-second acquisition window,
with at most one retry. Recovery replaces any regional `*.archive.ubuntu.com`
host (Azure until 2026-11, then `us-east-2.ec2`) in source files and the
runner's mirror list with the primary archive; the Azure-only rewrite matched
nothing once the runners moved, so the retry trickled from the same mirror. Suites,
components, signing keys and signature policy remain unchanged. Installation
runs once with `--no-download`, after acquisition, followed by both `ffmpeg
-version` and `ffprobe -version` under the original deadline. No lock is deleted
and no interrupted installation is retried.

A warm cache skips acquisition entirely. The workflow restores
`~/.cache/daisy-ffmpeg-apt` keyed on runner architecture and image
(`ImageOS`/`ImageVersion`), falling back to the newest entry for another
image (restore keys take the most recent match, which may be a newer image
during a rollout), and saves it straight after a preparation that was not an
exact hit and staged its own entry. The
directory holds apt's lists, the `.deb` versions that run installed (copied
aside before dpkg, filtered to installed versions afterwards) and the image that
wrote them. Every run prefills apt's archive with those `.debs`. apt itself reuses a
cached archive whose size matches the index without hashing it (apt 2.8
`pkgAcqArchive`), so the helper checks each one against the SHA256 the current
lists give for its package and version, and deletes any other before apt runs:
after `update` on the acquisition path, before the readiness check offline.
An archive `dpkg-deb` cannot read is deleted like a mismatch.
Only on the exact image that wrote them are
the lists restored too; then `apt-get install --print-uris` (no dpkg, no
download) must report nothing left to fetch, and installation proceeds with no
network at all. Otherwise the bounded acquisition above runs, downloading only
what the cached `.debs` lack. Restored lists are not re-verified (offline, the archive check is only as
good as those lists): cache entries
are written only by this repository's workflows, main's only by pushes to main,
the same trust that already governs `ci.yml`. A run that does not install
offline drops the restored directory before acquiring, and the workflow saves
only beside an image file naming this exact image (`staged=true`), so a failed or skipped refresh saves
nothing rather than another image's entry under this image's exact key. Cache
phases (prefill, hold, stage, drop) never fail the step except on unproven
group cleanup; cancellation or a spent budget still does.

Proof (2026-11-18, Ubuntu 24.04 arm64 container with `docker-clean` removed to
match the runner): a cold run staged 195 archives; the same image with
`--network none` passed offline in 12 s; a different image or no cache under
`--network none` failed; a new image with network downloaded 0 B of 127 MB. In
CI, the shards of a commit that blackholed the mirror passed from the warm cache.

Apt runs with `Dpkg::Use-Pty=0`: apt2.8.3 otherwise starts mutating dpkg
in a new session for its PTY, outside the tracked apt group. The versioned
[upstream implementation](https://salsa.debian.org/apt-team/apt/-/raw/2.8.3/apt-pkg/deb/dpkgpm.cc)
(`StartPtyMagic` / `SetupSlavePtyMagic`) and
[Ubuntu source package](https://archive.ubuntu.com/ubuntu/pool/main/a/apt/apt_2.8.3.tar.xz)
were read before selecting this option. Real qualification reconstructs fork
ancestry and session/group transitions before exec, identifies mutating
`--unpack` and `--configure` PIDs, and tests interrupted actual dpkg invocation
hooks using its documented
[`--pre-invoke` contract](https://manpages.ubuntu.com/manpages/noble/man1/dpkg.1.html).
A same-oracle re-evaluation of the original33ea trace must expose both escaped
mutating dpkg processes; it is an attributed negative control, not a new run.

Each child starts a new process group. Root signals that group, preserves its
ID after leader exit, sends KILL even if a TERM-resistant member outlives the
leader, and checks `/proc` for live members before admitting another phase.
Zombies cannot hold locks or do work. SIGTERM/SIGINT stop admission and trigger
bounded cleanup. Failed cleanup exits nonzero explicitly so a referenced child
cannot extend supervisor lifetime; it does **not** claim that an unkillable or
escaped process was terminated. This contains members remaining in the tracked
PGID, not arbitrary `setsid`/`setpgid` escapes. The disposable proof records the
actual Ubuntu apt methods, `_apt` identities, dpkg and hooks to check this limit
against the supplied image. Four real shards, Recording tests, successful
receipts, coverage and CI gate remain required. A preparation failure admits
neither tests nor successful receipts.

Run the disposable qualification through the normal machine-wide heavy queue:

```sh
bun scripts/heavy.ts sh scripts/ci-ffmpeg-proof/qualify.sh
```

It builds an native Ubuntu24.04/arm64 observer image with Bun1.4.2, then runs a fresh
container per scenario with only this source and an evidence directory mounted.
Real CI independently runs Ubuntu24.04/amd64. The slow-acquisition proxy maps
synthetic Azure/primary archive aliases to the signed Ubuntu ports backend on
arm64 via ordinary apt redirects (the backend bypasses the fault proxy); this tests recovery mechanics without asserting a mirror cause.
Python, strace and procps belong only to the disposable fault/observer fixture;
the production helper runs Bun. The image preparation installs observation
tools, then removes apt indexes/archives; ffmpeg is absent at candidate start.
Real cold/recovery apt runs and fault-controlled runs are reported separately.
The fixtures never access host package state, shared databases or other slots.
Original logs, process tables, traces, source hashes, image identity, exact
candidate SHA, elapsed time, exit statuses and downstream markers are retained.
Some fault controls age the launch stamp to simulate spent startup time; their
reports disclose that separately from physical elapsed time. The full-budget
installation stall uses an unaged original launch stamp.

Primary references read for this mechanism:
[Ubuntu apt-get](https://manpages.ubuntu.com/manpages/noble/man8/apt-get.8.html),
[apt configuration](https://manpages.ubuntu.com/manpages/noble/man5/apt.conf.5.html),
[HTTP acquisition timeouts](https://manpages.ubuntu.com/manpages/noble/man1/apt-transport-http.1.html),
[source formats](https://manpages.ubuntu.com/manpages/noble/man5/sources.list.5.html),
[process-group signal semantics](https://manpages.ubuntu.com/manpages/noble/man2/kill.2.html),
[boot-relative uptime](https://manpages.ubuntu.com/manpages/noble/man5/proc_uptime.5.html),
[Bun child-process compatibility](https://bun.sh/docs/runtime/child-process), and
[child lifecycle handles](https://bun.com/reference/node/child_process/ChildProcess/unref).
The [coreutils timeout manual](https://manpages.ubuntu.com/manpages/noble/man1/timeout.1.html)
documents parent/foreground and kill-grace behavior; nested timeouts alone were
not used as proof of aggregate descendant containment.

The maintainer adverse controls have a precise additional boundary: authenticated
package unpack is followed by disposable modification of one freshly unpacked
package's actual `.postinst`; interruption occurs inside an injected gate. The
configure pre-invoke injector returns promptly. It preserves the shebang and
remaining original body and retains package/version/action/path, original bytes
and hash, modified hash and exact diff. Only the real `.postinst` invocation
publishes gate readiness, after root and `_apt` descendants have installed their
TERM-resistant handlers. The oracle checks apt → mutating configure dpkg →
actual `.postinst` → gate/descendant lineage, identities and group membership,
then proves cancellation and the original unaged deadline with no surviving
known descendant or downstream success. This is fault-controlled execution at
the actual maintainer entry; it does not prove every unmodified script command
or an arbitrary session-escaping script is safe. The unmodified normal cold
trace remains separate evidence.

### Messaging refusal completion (ISSUE-1426)

Controlled recovery reads retain the actual authorized Flight bytes. A passive
witness on the application's existing reader proves EOF and a SHA-256 digest
and byte count equal to that response, correlated by its HTTP request ID.
It neither clones the stream nor initiates a read, and returns the original
fetch/read promises. The witness retains at most four responses and 1 MiB of
chunks per response; exceeding a bound fails completion. Payloads and digests
remain inside the proof; attachments contain only comparisons and counts.

This is distinct from network termination: Chromium can report `ERR_ABORTED`
after the decoder consumed EOF. In Playwright 1.63, the client resolves
`Response.finished()` only from `requestFinished`, so awaiting it after
`requestFailed` hangs. Run 43724810814 recorded that exact combination on the
third refusal. An abort alone never proves success. Completion additionally
requires the actual advice's committed refusal identity (or the independently
witnessed newer action render), no rejected/cancelled/aborted consumer, three
sequential reads with maximum pending one, stopped recovery and the unchanged
10-second deadline. Corrupt, truncated and wrong-identity byte controls fail.

The November 15 visual recovery changes only four attributed frames. The
November 4 snapshots predate notification preferences by kind and channel
(ADR 0124, commits `8082cb82b`/`c61b9eb72`), analytics navigation relocation
(`e6847afc6`) and rail divider/order corrections (`f46d6ad80`/`6369d6ddb`).
The replacement PNGs are the canonical Linux amd64 actuals from Browser E2E
43723616371, artifact 14165633456. Its runtime source and generated CSS match
main `9a27c321`; the intervening merges changed Markdown only. Pixel tolerance,
masks and all other baselines stay unchanged. Linux arm64 is a separate
renderer: record its result explicitly and use amd64 CI for canonical parity.

## Tab host Events qualification

`tab-host-events.integration.ts` exercises the production host Events reader
and lobby command route against PostgreSQL: empty setup and cancel make no
writes; create, rename, stage, fixed resolution, Round and time-slot forms
retain actual identities and enforce both lobby and slot guards. The area
proof additionally distinguishes setup permission from access to wording held
by a real unreleased Round. Neither a source identifier nor setup authority
grants access to held wording. Native fixture qualification counts frozen
judge slots after replacement, rather than retired participant identities.

The host-area integration also reads real Entries and Judges through their
own derived capability. It compares immutable entry makers and roster counts
with persisted sources, excludes a genuine pending judge invitation, refuses
a foreign event and rechecks canonical revocation. The live lists show
obligations as unconfigured; school affiliation never proves that a school
furnished a judge. Panel demand and lateness without a producer stay absent.

## Worker process suites

`apps/broadcast-worker/integration/process.integration.ts` starts the real
worker entry point with a restricted broadcast-worker login, durable PostgreSQL
claim/cursor rows and a local S3 HTTP adapter. A replacement encoder executable
holds an actual child process inside encoding. SIGTERM must stop and reap it,
drain in eight seconds (within Fly's thirty-second grace), leave both durable
cursors unchanged and publish nothing after shutdown. A lease moved to another
owner mid-encode must reap the encoder within a renewal and publish nothing
further, while the process keeps serving. The replacement is a controlled
stall, not proof of ffmpeg output quality.

`apps/audience-publisher/integration/publisher.integration.ts` starts the real
publisher under a restricted audience-publisher login: a Broadcast past its
window has its public state deleted and its withdrawal recorded, and SIGTERM
exits cleanly. A store that accepts connections and never answers must not
hold SIGTERM past the drain bound.
