# Database operations

Local development uses one shared Compose stack (Postgres on 15432, Redis on 6379) and a database slot per checkout ([ADR 0034](../decisions/0034-shared-stack-slots.md)). `bun slot:up` starts the stack, creates this checkout's dev, test and e2e databases if missing (`daisy`/`daisy_test`/`daisy_e2e` in the main checkout, `daisy_wt_<id>`/`daisy_wt_<id>_test`/`daisy_wt_<id>_e2e` in a worktree), migrates all three, provisions the test logins and writes their URLs into `.env`. The browser suite runs the production server as the loopback-only `daisy_e2e` login against the e2e database, never the test database, so integration row counts never see e2e rows (ISSUE-17); `bun slot:reset-e2e` empties it back to the baseline. `bun slot:down` drops a worktree's databases and Redis keys; `bun slot:prune` (also run by every `slot:up`) drops those of worktrees git no longer lists. Redis keys go by namespace with `SCAN` and `UNLINK`, never `FLUSHDB`. Never stop or recreate the shared stack while other checkouts use it.

Change a feature-owned schema file, run `bun db:generate`, review generated SQL and commit the new `packages/db/migrations/<timestamp>_<name>/` folder (`migration.sql` plus `snapshot.json`, the drizzle-kit 1.0 layout, [ADR 0038](../decisions/0038-drizzle-1-baseline.md)). Roles, grants and reference rows are hand-written, reviewed SQL appended to the generated migration. Once Daisy has real users, use expand/contract changes for rolling deployments; until then a merge to staging needs no deploy window, rolling-deploy compatibility or expand/contract staging, and a destructive migration only needs stating in its PR (DEC-304). At any stage, a migration must not be able to refuse and block a deploy: backfill before adding the constraint the backfill satisfies. Do not edit applied migrations; add a forward correction. The only sanctioned history rewrite is a baseline recorded in `policy/migration-baselines.json` (ADR 0023, ADR 0038, ADR 0913): every local and test database resets once, and a database that holds data adopts it in place ([one baseline](#one-baseline-adr-0913)). A merged folder that applied nowhere, stamped before folders a database has applied or chained on a parent another merged folder claimed, moves forward instead: regenerate it on main's head with its SQL unchanged and record the move in `policy/migration-restamps.json` (`from`, `to`, `adr`, `reviewBy`), which excuses exactly that folder leaving while the new one carries the same SQL; it is inert once the move lands. A local database that applied the old folder resets. Name each folder for its change, `bun db:generate --name <change>`: `bun migrations:check` refuses a name drizzle-kit drew from its word lists (`GENERATED_NAME`). Deploy migrations once as a release job before enabling dependent application code; do not run concurrently from every app instance. Back up production before destructive changes and test restore procedures ([restore rehearsal](restore-rehearsal.md), AUTH-7.6, staging-only until a production release). Production runtime credentials must not have schema-alter privileges: the web application connects as `daisy_web` and the realtime service as `daisy_realtime`, both created by the baseline, and migrations run with the separate owner credential.

Run `bun db:migrate` with DATABASE_URL locally. In production the runner reads `MIGRATION_DATABASE_URL` (the owner) and refuses to run without it, or when it names the same role as the runtime `DATABASE_URL` (`readMigrationConfig`, ISSUE-39). Production startup refuses a `DATABASE_URL` role that can create or alter objects in schema `public` (`refuseSchemaAlteringRole` over `runtimeRoleProblems` in `packages/db`, called by `apps/web/src/server/start.ts` for `daisy_web` and by `apps/realtime/src/serve.ts` for `daisy_realtime`, ISSUE-101). On Fly the owner credential lives only in the separate migrator app, never in a runtime app's secrets ([ADR 0041](../decisions/0041-migration-credential-in-a-release-only-app.md)). The secrets and the one-time `daisy_web` password step are in [deploy-staging](deploy-staging.md#database-credentials-issue-39). The runtime migrator (`packages/db/src/migrator.ts`) uses the native Bun driver and applies each pending migration folder in its own transaction, recording its journal entry atomically. Earlier committed folders remain applied if a later folder fails. This flushes deferred foreign-key events from reference inserts before subsequent schema alterations. `bun db:studio` is a local inspection tool and must not be exposed publicly. Reset (`bun db:reset`) is destructive and accepts only the current checkout's own dev and test databases, on loopback, with `ALLOW_DATABASE_RESET=yes`, never in production; it must never be part of startup. It recreates `public`, re-applies committed migrations and re-provisions the test logins (`provisionTestRoles`, the one place they are defined), so a reset never costs the browser suite its access.

**Release migrations are lock-bounded (ISSUE-112).** The release migration runs while the previous release still serves, and a DDL lock request that cannot be granted at once queues every later statement on that table behind it. The migrator's session therefore sets `lock_timeout = 1000` ms, below the runtime pool's `lock_timeout = 2000` ms, and `statement_timeout = 60000` ms, inside Fly's 5 minute release timeout (`MIGRATOR_SESSION` and `RUNTIME_SESSION` in `packages/db/src/session-bounds.ts`). A migration that cannot take its lock within 1 s fails with `55P03 lock_not_available`, the transaction rolls back, the release fails and the previous release keeps serving; app statements queued behind the lock request still get their lock inside their own 2 s bound. `packages/db/integration/migrator-lock-timeout.integration.ts` proves it against a held lock. Once real users exist, the expand/contract rule follows: hot-table DDL (`outbox`, `session` and any table the live app writes) must take only short locks, so an `ALTER TABLE` that rewrites the table, a blocking `CREATE INDEX` or a `CREATE TRIGGER` on a busy table becomes a smaller expand step, and a release that fails on the bound is retried when the table is quiet or split up, never run with a raised timeout.

**No backfill migrations pre-ship (ADR 0018, ADR 0023, ACTOR-1, plan revision 4.12).** Daisy has no deployed consumers, so a schema change that needs existing rows to carry a new application-owned identifier is never a data backfill: cuid2 must be minted at the application boundary (ADR 0018), and a migration cannot do that. ACTOR-1 (actors created at username-claim onboarding) shipped with no backfill migration for exactly this reason: instead, reset and re-migrate any local or test database holding rows from before that change (`bun db:reset` — see above — reapplies every committed migration onto an empty schema, so the actor-provisioning write path recreates rows going forward). Do not add a policy exception to reach for `gen_random_uuid()` or any other database-side generator as a substitute; reset the database instead. The sole historical-accounting exception is the superseded folder `20261107080513_fair_midnight`, now part of the baseline: it reconstructs missing casual-judge allowance identities from frozen Round/sponsor facts as specified in [ADR 0018](../decisions/0018-cuid2-identifiers.md) and [ADR 0117](../decisions/0117-premium-billing.md). It permits no actor/application provisioning backfill or runtime SQL ID generator.

**Migration concurrency:** generation is single-writer across the whole repository at a time — two branches that each run `bun db:generate` fork the snapshot chain (both new snapshots name the same predecessor). `bun migrations:check` reads the committed migrations tree of HEAD and of its merge base with `origin/main`, and fails any file outside `<timestamp>_<name>/migration.sql` and `snapshot.json` (a legacy `meta/` file included), a snapshot with no `migration.sql` beside it (the migrator would skip it silently), SQL without a snapshot, two folders sharing a timestamp, a broken `prevIds` chain, and any shared migration removed, displaced, or edited (SQL or snapshot). Resolve collisions by rebasing and regenerating the conflicting tail as a forward correction; never auto-rewrite applied migrations on `main` after the fact.

**A CHECK on a table that holds rows goes in two folders.** The first adds it `NOT VALID`: PostgreSQL reads no stored row, so it cannot refuse the deploy and holds its lock only for the catalog change, and every write from then on is checked. The next folder validates it inside a block that catches `check_violation` and leaves that one constraint `NOT VALID` with a warning, so a stored row that breaks the rule cannot block the release either. A write to a stored row that breaks a `NOT VALID` CHECK is refused unless it repairs the row, so the PR that adds one lists the query that finds such rows, and the owner runs it on staging before the deploy. The driver drops the migration's warning, so `bun db:migrate` itself prints one `migrate: constraint … is NOT VALID` line for each constraint left that way; a name it prints is a row to repair and a constraint to validate in a later migration. Where a stored violation has exactly one right repair, the first folder makes it before adding the constraint, with the seeded proof a row rewrite needs.

**Row rewrites are proven against rows (ISSUE-788).** CI and fresh slots migrate empty databases, so a statement that touches existing rows (an `UPDATE`, a `DELETE`, or an `INSERT` into a table the migration did not create) is never exercised there. `bun migrations:check` therefore fails a migration new on the branch that rewrites rows unless an integration test names its folder (`UNPROVEN_REWRITE`). That test is the seeded proof: `scratchDatabase` (`packages/db/integration/scratch-migrations.test-support.ts`) migrates a throwaway database to the folder before it, the test inserts the rows the rewrite touches, then it applies the folder and asserts the result. The check also fails a rewrite of table T followed by DDL on T in the same folder without an intervening `SET CONSTRAINTS ALL IMMEDIATE` (`PENDING_TRIGGER_HAZARD`). This is a conservative syntactic check: a rewrite can queue deferred constraint triggers on T, in which case PostgreSQL refuses the `ALTER TABLE` or `CREATE INDEX` with "cannot ALTER TABLE because it has pending trigger events". Put `SET CONSTRAINTS ALL IMMEDIATE;` before the DDL, which fires the queued checks then and there, or move the rewrite to its own folder. The rule's fixture is the folder that prompted it (`scripts/fixtures/room-closed-status.sql`): its `UPDATE rooms` queues the deferred `rooms_topic_matches_draw` trigger before `ALTER TABLE rooms`.

**A writer's own abort reads as a dropped client (ISSUE-809).** When a bounded transaction exceeds its budget, it closes its writer connection with the transaction still open, rather than return an uncertain writer to the pool. PostgreSQL then logs `unexpected EOF on client connection with an open transaction`. When that line appears for several writers in the same second, look for what stalled every round trip (database CPU, the network path), not for a network fault at that instant. On Fly, runtime apps dial Postgres directly over 6PN (`<db-app>.internal:5432`), never through Fly Proxy (`.flycast`); see [deploy-staging](deploy-staging.md).

Integration tests require explicit TEST_DATABASE_URL ending in `_test`, and TEST_REDIS_URL. `bun slot:up` writes and migrates this checkout's test database; `bun slot:up` also writes TEST_REDIS_URL: the slot's own Redis database (main 1, a worktree `2 + its port block`), where every integration test uses its own `t3-` namespace; the runner refuses any other database before it deletes anything (ADR 0034). Tests use unique identifiers/namespaces and clean up only owned records. Never point them at production. Use health checks in Compose and readiness before traffic. Database pool sizing is per process profile (ADR 0088): web holds 29 connections (competitive 10, social 4, audience 2, browse 2, control 10, 1 dedicated) realtime 7 (admission 1, renewal 2, control 1, 3 dedicated), and an observation owner (`realtime-observer`, ADR 0089) 11 (adding headers 1, projection 2, relay 1); the media worker's read-only `daisy_media_worker` login holds 3 (a pool of 2, and 1 dedicated `daisy_work` LISTEN, ADR 0154), outside any profile until ISSUE-854. The sum over replicas plus migrations/admin capacity must remain below PostgreSQL max_connections.

**The migration owner (ADR 0080).** Staging and production migrate as a
least-privilege owner, `daisy_migrator` on staging: `NOSUPERUSER NOCREATEDB
NOCREATEROLE NOREPLICATION NOBYPASSRLS`. It owns the participant database,
which makes it the owner of schema `public` through `pg_database_owner`. It
also owns schema `drizzle` and every table, index, sequence, type and
function it migrates, plus the trusted `btree_gist` extension. It has
`CONNECT` on no other application database (only PostgreSQL's default
PUBLIC `CONNECT` on `postgres`, `repmgr` and the templates, where it owns
nothing). So the `SECURITY DEFINER` authorization
functions run as the table owner, never as a superuser, and the credential
cannot open the admin database. Local and CI databases migrate as the
superuser `daisy`.

**Runtime roles (ADR 0032 §7, ADR 0038, ADR 0080).** Roles are cluster
objects. In staging and production the operator creates every runtime role
as superuser `postgres` before the migration that grants to it deploys.
The baseline's `CREATE ROLE ... LOGIN` is guarded by `IF NOT EXISTS`, so it
creates a missing role only locally and in CI. A PR that adds a role adds
its provisioning step to [deploy-staging](deploy-staging.md). If the role is
missing, the release fails safely: `permission denied to create role` rolls
back the migration and the web deploy does not run. Production sets role
passwords out of band, never committed.

- `daisy_web`, the web application's role: `SELECT, INSERT, UPDATE, DELETE`
  on every `public` table and `USAGE, SELECT` on every sequence (a
  `serial`/`bigserial` default calls `nextval()`, which table privileges do
  not cover), extended by default privileges to every table and sequence a
  later migration creates. Nothing that alters schema: no `CREATE` on
  `public`, no `TRUNCATE`, `REFERENCES` or `TRIGGER`, no access to the
  `drizzle` migration log.
- Both runtime roles are bound by the row-level security policies on
  tenant-owned tables ([tenant isolation](#tenant-isolation)); neither may
  hold `BYPASSRLS`.
- `daisy_realtime`, the realtime service's only credential (ADR 0032:
  "No web→realtime secret exists at all"): `SELECT` on `outbox`, `rounds`
  and `round_participants`, a column-scoped `SELECT (id, user_id)` on
  `actors`, and a column-scoped `SELECT (id, user_id, expires_at)` on
  `session` for the 60s continuous re-authorization check, never `token`,
  the bearer credential. No grant on `users` at all today: identity resolves
  through `actors.user_id`, which carries no PII. Default privileges never
  reach it. RT-3.2b's migration must add `SELECT` on the presence
  preference column and nothing else on `users`; RT-4.3a's must add
  `GRANT INSERT, UPDATE ON service_instances TO daisy_realtime;` and nothing
  else.
- `daisy_e2e`, local and CI only: the browser suite's loopback login, a
  member of `daisy_web` with no grant of its own, provisioned only by
  `provisionTestRoles` in `packages/db/src/slots.ts` (`bun slot:up`,
  `bun db:reset`, `bun slot:reset-e2e`, CI's `bun db:roles`). It never
  exists in production.

Integration tests connect as the migration owner, because their fixtures
and role checks need it; a test that must act as a runtime role switches to
it with `SET ROLE` on a dedicated session instead of setting a password.

## One baseline (ADR 0913)

`20261121235720_baseline` holds the schema that the 153 folders through
`20261121235720_guardian_pending_friend_holds` built. Folders after that
cut-off apply on top as usual. It was generated by
`bun packages/db/scripts/generate-baseline.ts` from a database migrated the
old way (the superseded folders read from git at the recorded commit),
because the schema's functions, triggers, policies and grants exist only in
migration SQL. `baseline-catalog.integration.ts` builds both databases and
fails on any catalog entry or reference row that differs. Never edit the
baseline by hand.

**A new folder sits after the baseline.** Its timestamp is later than
`20261121235720`, so the baseline stays the first folder (`bun
migrations:check` refuses a folder before it: as a branch that does not start
from the baseline while the sanction is live, and as `REWRITTEN_HISTORY` once
the baseline is on main), and its snapshot's
`prevIds` names the newest folder's snapshot. The baseline's snapshot keeps
the cut-off snapshot's id (`011a01df-…`), so a folder generated on a branch
cut before the baseline already chains to it and needs no regeneration. A
branch that takes the baseline from main resets its local and test databases
once; nothing else changes. Never move a folder before the baseline or fold it
into it: once a database has applied a folder, that folder stays a later
folder in its journal, and adoption expects it there.

**Local and test databases** reset once: `bun db:reset`, or `bun slot:up`
for a new slot. A database migrated the old way refuses to start this image
(`Database migration history does not extend this image`), and `bun
db:migrate` fails on it at the baseline's first statement, rolling back.

**Staging, and production if it exists before this lands, adopt the baseline
in place.** Only the owner runs this. No agent runs it, or any command,
against staging or production. `bun db:adopt-baseline` builds a reference
database from the image: the baseline, then exactly the later folders the
live journal records. Then, in one transaction on the live database, it:

1. locks the journal;
2. requires the journal to be exactly the superseded history (names, hashes
   and timestamps, `packages/db/scripts/baseline/superseded-journal.json`)
   followed by image folders;
3. requires the live catalog to equal the reference's;
4. deletes the superseded journal rows and records the baseline in the first
   of their ids.

It refuses on any difference, prints each one, and changes nothing. It never
writes a table row. A database created after the baseline lands migrates
from it and needs no adoption.

**How a deploy crosses the swap.** No image passes the start-up check on both
sides of the swap. An old image needs the superseded journal rows; this image
needs the baseline's. The check runs only when a machine starts, so:

Staging, from a checkout of the merge commit with `flyctl` logged in as the
owner (the same operator access as [deploy-staging](deploy-staging.md#database-credentials-issue-39)).
No agent runs any of it; no builder has run these commands against Fly.

0. **Check before merging**, while the old image can still ship a fix. Do
   step 3, then build the PR head's image as in step 4 (from a checkout of
   the PR's head, `SHA` its commit) and run the check, which proves
   everything the adoption proves and stops before the swap. The fly flags
   come first and `--` ends them, so `--check` reaches the script:

   ```sh
   fly machine run "registry.fly.io/daisy-debate-staging-migrate:baseline-${SHA::7}" \
     -a daisy-debate-staging-migrate --rm --restart no --region ord \
     --vm-size shared-cpu-1x --vm-memory 512 \
     --env ADOPTION_REFERENCE_DATABASE=daisy_baseline_reference \
     -- bun /app/packages/db/scripts/adopt-baseline.ts --check
   fly logs -a daisy-debate-staging-migrate --no-tail
   ```

   Expect `adopt-baseline --check: adoptable; … nothing changed`. If it
   refuses, fix the cause on main the ordinary way, with a folder after the
   cut-off that staging applies (a CHECK that staging left `NOT VALID` is one
   such cause, because the reference validates it), take main into the PR,
   and check again. Drop and recreate the reference between runs (steps 6
   and 3).

1. **Pause the deploy rail** before merging, so the merge does not release
   on its own: `gh workflow disable deploy-staging.yml`. A disabled
   `workflow_run` workflow drops the CI event, so step 5 dispatches it by
   hand. Hold staging restarts until step 5 finishes.
2. **Merge**, then check that staging had applied every folder main held up
   to the merge (the last green deploy's `DEPLOY_SHA` is main's tip before
   the merge), so its journal is the superseded history plus later folders.
3. **Create the empty reference database**, as `postgres`, owned by the
   migration owner:

   ```sh
   printf 'CREATE DATABASE daisy_baseline_reference OWNER daisy_migrator;\n' \
     | fly ssh console -a daisy-debate-staging-db \
         -C 'sh -c "psql -X -q -v ON_ERROR_STOP=1 postgres://postgres:\$OPERATOR_PASSWORD@localhost:5433/postgres"'
   ```

4. **Build the merge commit's migrator image without releasing it, then run
   the adoption on a one-off machine of the migrator app**, which alone holds
   `MIGRATION_DATABASE_URL`. The command reaches the reference through that
   same credential, so only the reference's name is passed:

   ```sh
   SHA=$(git rev-parse HEAD)   # the merge commit
   fly deploy -c fly.migrate.toml --local-only --build-only --push \
     --image-label "baseline-${SHA::7}" \
     --build-arg APP_VERSION="${SHA::7}" --build-arg GIT_COMMIT="$SHA"
   fly machine run "registry.fly.io/daisy-debate-staging-migrate:baseline-${SHA::7}" \
     -a daisy-debate-staging-migrate --rm --restart no --region ord \
     --vm-size shared-cpu-1x --vm-memory 512 \
     --env ADOPTION_REFERENCE_DATABASE=daisy_baseline_reference \
     -- bun /app/packages/db/scripts/adopt-baseline.ts
   fly logs -a daisy-debate-staging-migrate --no-tail
   ```

   It runs by absolute path for the same reason as the release command
   (`fly.migrate.toml`): the image's WORKDIR, `apps/web`, has no such script.
   Expect `adopt-baseline: 20261121235720_baseline replaces 153 journal rows;
N later folders kept`. If it refuses, nothing has changed. A cause that
   step 0 did not see (staging moved after the check) cannot be fixed
   forward from here: this image's migrator cannot run against the old
   journal, and the reference applies only folders the journal records.
   Revert the merge on main, so main ships the old image again, fix the
   cause there, and land the baseline again from step 0.

5. **Release the merge commit**: `gh workflow enable deploy-staging.yml`, then
   `gh workflow run deploy-staging.yml --ref main`. Confirm the run's
   `DEPLOY_SHA`, the image's `GIT_COMMIT` and the health response's deployment
   metadata all name the merge commit. The migrator finds nothing pending
   before the baseline and applies any newer folder, and then the web,
   realtime and worker images start.
6. **Drop the reference database**: the same `fly ssh console` line as step 3
   with `DROP DATABASE daisy_baseline_reference;`.

Between steps 4 and 5, machines on the old image keep serving, but one that
restarts refuses to start, so keep that window short. After the swap, roll
back with a forward fix, never with an old image.

When staging and production have both adopted the baseline, the generator,
the old-way builder, the superseded journal, the adoption command and the
catalog-comparison suite are deleted (a task on the board, ADR 0913 §6).

## Tenant isolation

Every table that carries an isolation key (`organization_id` or `lobby_id`), or references one that does, is fenced by row-level security or exempt by name with a reason. `packages/db/src/tenant-isolation-manifest.ts` is the list: each tenant-owned table, which key it carries, whether the person a row is about may read it, and whether any tenant may read it. The policies come from a closed set of shapes:

| Shape                                     | What it allows                                                                         |
| ----------------------------------------- | -------------------------------------------------------------------------------------- |
| Scope (`<table>_scope`, all commands)     | Rows whose key is the transaction's organization or lobby scope                        |
| Subject (`<table>_subject`, `SELECT`)     | The rows about the person in the subject scope, across tenants                         |
| Open read (`<table>_open_read`, `SELECT`) | Every row: identity rows and definitions, which are listed and resolved across tenants |

The scope is three transaction-local settings (`daisy.organization_scope`, `daisy.lobby_scope`, `daisy.subject_scope`), read by `daisy_organization_scope()` and its siblings and set only by `withScope` and `scopeTransaction` in `packages/db/src/tenant-scope.ts`, with ids taken from rows loaded by id after `authorize` allowed the operation. With none set every predicate is null, so the runtime role reads and writes no fenced row. A scope does not survive its transaction, so a fenced read outside one sees nothing. The fence stops a query that forgot its `WHERE`; it does not stop SQL injection, since the runtime role can set the same settings.

Tables generally enable row-level security and let the migration owner inspect rows during migrations and fixtures. `restriction_lobby_waivers` also forces row-level security. An owner without `BYPASSRLS` needs the guardian or child subject scope to inspect that person's waiver evidence. A runtime role must not bypass policies. `runtimeRoleProblems` reports a `BYPASSRLS` role with the other refusals. `daisy_realtime` holds no privilege on any tenant-owned table.

**The check.** `tenantIsolationProblems` (`packages/db/src/tenant-isolation.ts`) compares the catalog with the manifest and reports a tenant-owned table without row-level security or with a policy that differs from its declared shape, an undeclared table that carries a key or references a tenant-owned table, a nullable key outside the `<table>_one_tenant_key` CHECK, any `tournament_id` column, a privilege held by `PUBLIC` or `daisy_realtime`, and a declaration that names no table. It runs in `tenant-isolation.integration.ts` (which also proves it passes after each migration folder), in `bun doctor` (`tenant-isolation`) and at production start-up, where `startProductionServer` refuses to serve after the runtime-role refusal and before Next is prepared.

**Startup with a newer database.** Production startup reads the image's
committed SQL hashes/timestamps and latest generated snapshot. In one read-only
REPEATABLE READ transaction it requires the complete image history as an exact
prefix of the live journal, every image table and column still present, and all
image-declared tenant fences intact. Only a strictly newer journal permits
unused added tables outside that image's snapshot; extra columns and functions
do not change those requirements. Equal, missing, reordered or divergent
history never excuses an undeclared tenant table. This establishes additive
version tolerance, not compatibility with removed columns or changed stored
contracts. Doctor and integration authoring checks remain exact over the whole
catalogue.

The PC-3 staging release applies the lobby-permission migration and then starts
the current web image. That image declares the new `restriction_lobbies` write
policies and the waiver evidence fence. A pre-PC-3 image refuses to restart
against the migrated schema because its manifest lacks the new policies. After
the migration, recovery uses the current image or a forward fix.

The release runner owns the journal and refreshes a narrow read grant after
successful migration, including a release with no pending folders:
`daisy_web` gets schema `drizzle` USAGE and SELECT on journal `id`, `hash`, and
`created_at` only. It gets no journal INSERT/UPDATE/DELETE, sequence or schema
CREATE privilege. Runtime startup never creates or grants anything; a missing
journal permission refuses startup. The image containing this startup check
must be released through that runner first. Its previous unpatched image
cannot gain this behavior without a code rollout. See the
[Daisy Tab staging procedure](daisy-tab-staging.md) for the hold and the
irreversible seat/outcome rewrite.

**Adding a tenant-owned table.** Add its manifest entry, generate the migration, and append what `bun packages/db/scripts/tenant-policies.ts <table>` prints, in the same folder that creates the table, so the check passes after every folder. Widening a policy by hand makes the check fail by design: a read across tenants goes through the subject shape, the open read shape, or a registered `SECURITY DEFINER` function.

**Adding a cross-tenant read.** Write it as a `SECURITY DEFINER` function with `SET search_path = pg_catalog, public, pg_temp` (`pg_temp` last: unlisted, it is searched first), `REVOKE ALL ... FROM PUBLIC` and `GRANT EXECUTE` to exactly the runtime roles that call it, and register it in the manifest's `definers` with those roles and why its output discloses no more than its callers may know. `tenantDefinerProblems` fails any definer, in any schema, whose definition names a tenant-owned table or calls a registered definer without a registration of its own, and a registered one that is missing, not pinned with `pg_catalog` first and `pg_temp` last, open to `PUBLIC` or run by other roles ([ADR 0158](../decisions/0158-linked-adults-in-one-registered-function.md)).

**Refusals the database makes itself.** Triggers refuse, for every role, an UPDATE or DELETE of `action_history`, `results`, `result_entries`, `result_speakers`, `certifications`, `certification_results`, `releases`, `conflicts` and `ballot_definition_versions`; any change to a grant but its one revocation; a change to a template's pins or a pool resolution's wording; any change to a published draw or to the fixtures and results it holds; a fixture moving any way but draft to published to withdrawn; a change to a published fixture's entries; a second settlement of a held command; a Room moved to another lobby; and a ballot screening whose lobby is not that of its ballot's Room. Each raises SQLSTATE 23514 with a constraint name, as a CHECK would. `daisy_web` also holds no UPDATE or DELETE on the append-only tables, no DELETE on `grants` or `pending_commands`, and no DELETE on `restriction_lobbies`. A child can insert the identity of their pending adult-lobby request and the addressed guardian can fill its signature columns once, under the active link and exact lobby scopes. Guardian links and child-account requests have subject-scoped INSERT and UPDATE. Guardian consent evidence has subject-scoped INSERT and SELECT, with an immutability trigger covering UPDATE and DELETE (ADR 0163).

**Tests over these tables never commit.** The tab record cannot be deleted, so a suite cannot clean up after itself: it runs in one transaction that is rolled back (`inRolledBackTransaction` in `packages/db/integration/tab.test-support.ts`), acts as the runtime role with `SET LOCAL ROLE`, and builds on the sample tournament that file loads through the runtime role under scope.

**Retention (ISSUE-8 AC5).** One retention sweep in each web server
process (`apps/web/src/server/retention-sweep.ts`, at start-up and then
hourly) prunes every retained store in bounded batches: `verification` 24 h
past expiry, `outbox` 24 h after `created_at`, `email_delivery_event` 30 days
after receipt, `email_delivery` 30 days after its last status change, and
the Redis online-presence set's lapsed members. `email_suppression` is never
pruned. Every database batch is one call of `deleteExpiredBatch`
(`packages/db/src/retention.ts`): one autocommitted, oldest-first,
`FOR UPDATE SKIP LOCKED` delete of at most `RETENTION_BATCH_LIMIT` (500)
rows, never inside a transaction, so it never holds back the
`pg_snapshot_xmin` that `drainOutbox` waits on and never blocks a writer.
Each target logs `retention.sweep.completed` or `retention.sweep.failed`
with its `operation`; a failing target never stops the others. A run that
succeeded and drained on every target also logs `retention.run.completed`, the only event
the `cleanup_missed` alert reads.

**Outbox retention throughput (RT-2.2).** The outbox target deletes batches
of 200 rows, up to 200 batches per run (40,000 rows/run), sized against an
expected write rate of 10 rows/s (36,000 rows/hour) so one run always clears
a full hour's growth with headroom.

**Rating seasons (ADR 0055 and ADR 0162).** A league manager opens, edits and closes a season through Tournaments → Browse tournaments → Your leagues → Standing lobbies → Manage. Each lobby has at most one active season. Closing pauses ranked play in that lobby and preserves its standings. Opening the first production season remains a human-only task (RATE-H.1).

Database availability is necessary but not sufficient readiness. Deployers must ensure migrations are applied, monitor storage/replication/backup lag, enforce TLS for remote database and Redis connections, and set network access policy. Local plaintext credentials are intentionally confined to loopback. Redis persistence is off locally to expose accidental reliance on durable cache state.

## Bounded transcript transactions

Transcript append, sealing and freeze adapters share `createBoundedTransaction`
(`packages/db/src/bounded-transaction.ts`) over their existing Bun SQL pool.
Inject a monotonic millisecond clock. The callback receives a runtime-enforced
`select`/`insert`/`update`/`delete`/`execute` facade. Nested transactions, raw client
access and manual transaction/session controls are refused; refusal poisons the
attempt even if the callback catches it. Each admitted attempt reserves a watchdog
connection before its writer; the 3,000 ms whole budget includes pool acquisition,
setup, locks, callback and commit. Writers are admitted on the competitive lane (ADR 0088),
weighing two connections per attempt. Callbacks perform
only database work and deterministic computation; provider calls run afterward.

The writer sets local statement, lock and idle transaction timeouts to 2,000 ms.
On failure or deadline the adapter aborts the callback signal, cancels queries
and destroys only its reserved writer connection. The already reserved watchdog
has another 1,000 ms to terminate/verify absence of that exact backend using both
PID and server `backend_start`, restricted to the same database and login role.
A reused PID is never sufficient authority to terminate. No additional SQL pool
or role privilege is introduced. The implementation follows the pinned
[Bun 1.4.2 SQL documentation](https://github.com/oven-sh/bun/blob/bun-v1.4.2/docs/runtime/sql.mdx)
and its reserved-connection implementation. Drizzle statements without parameters
use the same reserved connection's tagged prepared path: Bun's `unsafe(text, [])`
simple-query path sends a trailing Flush after ReadyForQuery, disarming the
PostgreSQL idle timer. The tagged path ends with Sync and preserves the actual
server idle backstop; the real idle-session regression test must stay green.

An unavailable watchdog or ambiguous commit produces an infrastructure refusal
with recovery pending. Callers leave the durable operation pending and retry its
idempotent identity after recovery; an error never proves transcript freeze or
successful rollback. Only an actual `COMMIT` completion tag returns the callback result: PostgreSQL
answers COMMIT with ROLLBACK when a callback has swallowed an earlier SQL error.
The callback scope closes before commit starts, and all exits dispose the signal
and native query lifetime, including success; retained handles and lazy queries
cannot later mutate the released connection.
Focused real PostgreSQL integration suites cover cumulative statements, lock and
statement stalls, idle callbacks, lost cancellation, unavailable recovery,
reservation exhaustion, pool recovery and backend identity reuse.

Callback SQL is lexed using PostgreSQL identifier/literal boundaries before it
reaches the prepared driver. Schema qualification, quoted identifiers and comments
cannot hide `set_config` or the writable `pg_settings` configuration view.
Both CR and LF terminate line comments. The view is excluded entirely from callback
SQL, including nested/CTE and EXPLAIN forms: its UPDATE has session-setting effects
that persist after COMMIT ([PostgreSQL 18 pg_settings](https://www.postgresql.org/docs/18/view-pg-settings.html)).
Single-quoted, escaped, continued and dollar-quoted
literal data is skipped rather than treated as SQL identifiers. The adapter pins
`standard_conforming_strings=on`; Unicode-escaped **SQL identifiers** (`U&"..."`,
including custom `UESCAPE`) are refused in this canonical-schema adapter rather
than partially decoded. Unicode application text remains bound data. See
[PostgreSQL 18 lexical structure](https://www.postgresql.org/docs/18/sql-syntax-lexical.html).
Only the adapter's own setup can configure its backstops.

Attendance uses the same factory instance, pool and writer/watchdog admission
counter with a per-attempt `executionMs: 900` slice. Overrides can only shorten
the configured execution budget. Its server backstops are at most 900 ms;
exact-backend recovery and known-abort marker closure share another 1,000 ms.
The remaining 100 ms is overhead margin against attendance's 2,000 ms bound.
The transcript default remains 3,000 ms. A factory name or validated option is
not timing evidence: the actual marked Round-contention integration test must
prove the complete path finishes within 2,000 ms.

The first writer identity SELECT, before BEGIN or application locks, returns
PostgreSQL `statement_timestamp()` as a UTC string with all six fractional digits,
plus PID and unmodified `backend_start::text`. This is the admission receipt;
callbacks consume it without resampling or converting it through a millisecond
Date. An optional per-attempt lifecycle writes the RT owner's pending marker on
the separately reserved control connection. The adapter owns that control
transaction and its scoped DML facade: `open(control, metadata)` must COMMIT
before writer BEGIN, and `close(control, metadata, outcome)` must COMMIT after a
known writer outcome before a reusable writer reservation is released. Control
callbacks have the same SQL/lifetime/refusal and truthful COMMIT protections as
writer callbacks. Transactions explicitly use READ COMMITTED.

Unknown COMMIT or failed marker cleanup leaves durable pending evidence. The
adapter destroys/quarantines the writer rather than releasing it to a later
logical attempt. Internal pending errors provide a settlement handle: `confirm()`
uses the same pool and exact original backend incarnation; `settled` resolves
only to `backend-absent` after positive verification. Absence never proves COMMIT
versus rollback. RT reconciliation then reads the command ledger in a fresh
READ COMMITTED statement before closing the marker. Samplers and adjudicators
must postpone while pending markers remain; expiry, process flags or an elapsed
recovery timer cannot establish healthy availability. Provider work remains
outside these transactions. RT owns complete receipt-window, durable marker,
availability and adjudication acceptance; primitive integration fixtures alone
do not establish that full consumer behavior.

## Session deletes and the revocation trigger

Every `DELETE` on `session` runs the statement-level trigger
`daisy_session_revoked_control` (ADR 0032 §5), which appends one
`session.revoked` outbox row per deleted live session whose account has an
actor, plus one `pg_notify`, in the deleting transaction. The writers that
delete sessions, and what each one costs:

| Writer                                                   | What it deletes                     | Controls appended                                                                    |
| -------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------ |
| Better Auth sign-out and `/revoke-session`               | one session                         | one                                                                                  |
| `revokeOtherSessions` (revoke-all, email change)         | the account's other or all sessions | one per deleted session                                                              |
| `revokeSessionUnlessAddressHeld` (sign-in address check) | one fresh session                   | one; nothing reads it, the session never reached a client                            |
| `purgeExpiredSessions` (retention)                       | expired sessions                    | none: expired sessions are skipped                                                   |
| `purgeAllForRestore` (AUTH-7.6)                          | every session                       | one per live session, on a copy not yet taking traffic; they age out with the outbox |
| `deleteProvisionalUser` cascade                          | a provisional account's sessions    | none: such an account has no actor                                                   |
| An operator's emergency `DELETE FROM session`            | every session                       | one per live session; connected sockets close at once                                |

`TRUNCATE session` fires no row or statement delete trigger: use `DELETE`
for any reset that must close live sockets. A database reset that recreates
the schema drops the trigger with it; migrations recreate it.

## Beta Season 1

Beta uses the existing main-after-green-CI staging workflow, migrator first,
then the web/runtime image from the same commit. See
[staging deployment](deploy-staging.md). The parent coordinates authorized
execution; builders do not merge or access production. Before activation,
verify workflow `DEPLOY_SHA`, image `GIT_COMMIT` and the health response deployment metadata agree with
the eligible merged candidate. A branch image or an unreviewed newer main tip
is not the approved operation.

In the deployed staging app, a league manager opens the season through Tournaments → Browse tournaments → Your leagues → Standing lobbies → Manage. Check the name, start date and active status on the specific lobby and verify that the member leaderboard shows its season. Keep competitive records intact if an operation needs investigation.

Authorized beta checks cover the Freestyle ladder (ADR 0142): native opt-in setup,
selected resolution/strike freeze, eligible human/AI judged and forfeit result,
one matching ledger pair, actor+ladder+season projection, exact leaderboard,
profile and Round figures, provisional state and judge blinding. Check empty
ladders truthfully before any results. Save scrubbed evidence on the existing
slice plan. Actual live activation/standing/UI evidence remains open under
RATE-5 until this operation occurs after deployment; isolated proofs and code
merge-readiness do not claim it.

If a migration fails, retain its transactional failure evidence and repair forward.
If deployment verification fails, use the existing deploy incident process.
RATE-H.1 gates the first production season.
