# Production runbook (LAUNCH-1)

How a human stands up Daisy's production environment, launches it, and then
releases, rolls back, restores and rotates it. This document authorizes nothing
by itself: every step that touches production identity, secrets, a deploy or
data is the owner's, under the sign-offs in the [go/no-go checklist](#gono-go-checklist).
No agent runs any of it, holds any production credential or reads any
production secret.

Shape (DEC-513, answering ISSUE-1538): **one production environment behind
the existing invite gate, with billing on.** Staging (org `daisy-debate`,
[deploy-staging](deploy-staging.md)) is the rehearsal environment. There is no
separate open beta.

This runbook is derived from what staging already runs: every `fly*.toml`,
`.github/workflows/deploy-staging.yml` and the staging runbooks. Each step
names the staging section it repeats. It does not restate the process model
([production operations](production.md)), the rotation mechanics
([secret-rotation rehearsal](secret-rotation-rehearsal.md)) or the restore
mechanics ([restore rehearsal](restore-rehearsal.md)); it says how each
applies here. Where production needs a value nobody has recorded, the step
names the open decision ([Open decisions](#open-decisions)) instead of a value.

## Rules for every step

- **Own organisation.** Production runs in its own Fly organisation, never in
  `daisy-debate` (DEC-253). A staging token, including the staging log
  shipper's read-only org token, cannot read it by construction. Never create
  a production app in the staging org or a staging app in the production org.
- **Human only.** Production deploys, secrets, data actions and the first
  season are the owner's. Agents hold no production Fly, admin, vendor or
  GitHub credential (ISSUE-132, DEC-14). No production token is stored as a
  GitHub repository secret: promotion runs from the operator's own machine.
- **Never automatic.** A merge to main deploys staging only. Production
  receives an exact candidate SHA, by hand ([Releasing a candidate](#releasing-a-candidate)).
- **Secrets never appear.** Generate each value in the shell from the OS
  CSPRNG or take it from the vendor, and pipe it straight into
  `fly secrets import` over standard input. Never pass a value as a command
  argument, print it, paste it into chat, PageSpace, a PR or a commit, or
  write it to a file outside `mktemp` (the [safe pattern](secret-rotation-rehearsal.md#safe-pattern)).
- **The migration credential lives only in the release-only migrator.** Web
  and realtime never receive `MIGRATION_DATABASE_URL`; production startup
  refuses it ([ADR 0041](../decisions/0041-migration-credential-in-a-release-only-app.md)).
  No migration runs anywhere but the two migrator configs. Every other app
  built from `apps/web/Dockerfile` runs its configuration check as its
  `release_command`, which never migrates
  ([ADR 0940](../decisions/0940-release-checks-configuration-before-rollout.md)).
- **Logs keep the 30-day ceiling** (DEC-42); the log store's TTL is 28 days
  ([ADR 0084](../decisions/0084-operational-log-pipeline.md)).
- **Vendor adapters stay inert without keys** ([ADR 0037](../decisions/0037-error-tracking-and-product-analytics.md)).
  A processor goes live only after PRIV-H records it.
- **No server-to-self requests.** Nothing may rely on unchecked edge behaviour
  ([production operations](production.md#form-actions-and-the-public-edge)).
- **Forward-only after first data.** From the first production row, the
  greenfield baseline squash ends: migrations are forward-only and
  expand/contract for rolling deploys, without exception (ADR 0023, DEC-304).
- **flyctl flags.** Every command below was written against the flyctl the
  staging runbook verified (v0.4.105). Before stand-up, run `fly version` and
  re-check any flag whose `--help` has changed.

## Names

Production names follow staging's, with `production` in place of `staging`
(DEC-524, recorded on the owner's behalf and open until confirmed). The
production configs PR (ISSUE-1556) may still rename them before anything is
created.

| Concept                        | Staging                                  | Production                                                     |
| ------------------------------ | ---------------------------------------- | -------------------------------------------------------------- |
| Fly organisation               | `daisy-debate`                           | `daisy-debate-production`                                      |
| App prefix                     | `daisy-debate-staging`                   | `daisy-debate-production`                                      |
| Participant database           | `daisy_debate_staging`                   | `daisy_debate_production`                                      |
| Admin database                 | `daisy_admin` on the participant cluster | `daisy_admin` on its own cluster (ADR 0077, ISSUE-1554)        |
| Operator audience              | `daisy-web:staging`                      | `daisy-web:production` (an accepted value in `operatorFields`) |
| Public origin                  | `https://beta.daisydebate.com`           | ISSUE-1552                                                     |
| Region                         | `ord`                                    | ISSUE-1547                                                     |
| Admin tailnet origin           | `https://daisy-admin.tail51baf2.ts.net`  | ISSUE-1554                                                     |
| Redis namespace (`[env]`)      | `daisy`                                  | `daisy` (per-app Redis, so no collision)                       |
| Sentry `SENTRY_ENVIRONMENT`    | staging's value                          | `production`                                                   |
| Release flag default (`[env]`) | `DAISY_RELEASE_FLAG_DEFAULT = "enabled"` | never set (refused outside `daisy-web:staging`, ADR 0118)      |

The shell snippets use these variables. Set them once per session:

```sh
ORG=daisy-debate-production
APP=daisy-debate-production
REGION=<region from ISSUE-1547>
gen_hex() { bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))'; }
gen_b64url() { bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"))'; }
```

## Topology

Production mirrors staging's proven shape. Every app is its own Fly app,
created only by the owner.

| App                                                        | Derived from                                                                                                                       | Image                                  | Reachability                                | At launch                                                                                                 |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `daisy-debate-production`                                  | `fly.toml`                                                                                                                         | `apps/web/Dockerfile` (default target) | Public HTTPS through the gate (ADR 0116)    | Yes                                                                                                       |
| `daisy-debate-production-migrate`                          | `fly.migrate.toml`                                                                                                                 | `apps/web/Dockerfile` (default target) | No services, no machines                    | Yes                                                                                                       |
| `daisy-debate-production-db`                               | `fly postgres create`                                                                                                              | Fly Postgres                           | 6PN only                                    | Yes (hosting is ISSUE-1549)                                                                               |
| `daisy-debate-production-redis`                            | `fly redis create`                                                                                                                 | Upstash                                | Private URL                                 | Yes                                                                                                       |
| `daisy-debate-production-realtime`                         | `fly.realtime.toml`                                                                                                                | `apps/web/Dockerfile`, `realtime`      | Public WebSocket                            | Yes                                                                                                       |
| `daisy-debate-production-media-worker`                     | `fly.media-worker.toml`                                                                                                            | `apps/web/Dockerfile`, `media-worker`  | Calls out only                              | Yes                                                                                                       |
| `daisy-debate-production-livekit`                          | `fly.livekit.toml`                                                                                                                 | `infra/livekit/Dockerfile` (pinned)    | Public HTTPS, UDP 7882, TCP 7881; 6PN       | Yes                                                                                                       |
| `daisy-debate-production-livekit-b`                        | `fly.livekit-b.toml`                                                                                                               | `infra/livekit/Dockerfile` (pinned)    | As node A                                   | Yes (node count is ISSUE-1548)                                                                            |
| `daisy-debate-production-admin`                            | `fly.admin.toml`                                                                                                                   | `apps/web/Dockerfile`, `admin`         | Tailnet HTTPS Serve only, no public address | Yes, after PRIV-H records Tailscale                                                                       |
| `daisy-debate-production-admin-migrate`                    | `fly.admin-migrate.toml`                                                                                                           | `apps/web/Dockerfile`, `admin-migrate` | No services, no machines                    | Yes                                                                                                       |
| `daisy-debate-production-admin-db`                         | `fly postgres create`                                                                                                              | Fly Postgres                           | 6PN only                                    | Yes (separate cluster, ISSUE-1554)                                                                        |
| `daisy-debate-production-clickhouse`                       | `fly.clickhouse.toml`                                                                                                              | `infra/clickhouse/Dockerfile`          | 6PN only, no IPs                            | Yes (DEC-252, DEC-253)                                                                                    |
| `daisy-debate-production-log-shipper`                      | `fly.log-shipper.toml`                                                                                                             | `apps/web/Dockerfile`, `log-shipper`   | 6PN only, no IPs                            | Yes                                                                                                       |
| Egress, encoder, recorder, audience publisher, media Redis | `fly.egress.toml`, `fly.broadcast-worker.toml`, `fly.recording-worker.toml`, `fly.audience-publisher.toml`, `fly.media-redis.toml` | as staging                             | as staging                                  | **No.** Watch capture stays off in production until WATCH-H ([Adding Watch](#adding-watch-after-watch-h)) |

Every app in the production org shares its default 6PN, so every machine can
reach every other machine's private address. On staging each app beyond the
first three needed a recorded owner sign-off to join (deploy-staging,
"Pre-condition: owner sign-off before another app joins the org": DEC-230,
DEC-354, DEC-250). Production needs the same: before step 2, the
owner records one decision (`bun decision:record`, confirmed by the owner)
admitting exactly the apps the table marks **Yes** at launch to the production 6PN, and the
web app's operator listener on its 6PN address `:8081`. An app not named in
it is not created.

## Before you start

1. **The open decisions are answered.** Every row of [Open decisions](#open-decisions)
   needed before stand-up has an owner answer on its issue.
2. **The production configs are committed** (ISSUE-1556): one reviewed config
   per app, derived from the staging file by the substitution table below,
   with `scripts/verify-deploy-config.ts` and `scripts/verify-service-apps.ts`
   extended to check them. It is a deploy-rail change and takes the owner's
   sign-off. Until it merges, stand-up cannot start: never deploy from an
   uncommitted config.
3. **The vendor accounts exist** ([Vendor accounts](#vendor-accounts)) and
   PRIV-H records each processor before its key is set.
4. **The candidate is chosen** ([Releasing a candidate](#releasing-a-candidate), step 1).
5. **The operator machine** has flyctl, Docker (every image builds on this
   machine, never on Fly's builder, ISSUE-542), Bun 1.4.2, `jq`, the `resend`
   CLI (step 8 reads the webhook signing secret with it, and mail rotation
   uses it), and a checkout of the repository with
   `bun install --frozen-lockfile` run in it. The repository scripts this
   runbook calls (`scripts/staging-security-probe.ts`,
   `scripts/admin-deploy-target.ts`) run from that installed checkout; images
   are built from a separate `git archive` of the candidate, which has no
   `node_modules`.

### Substitution table for the production configs

Each production config is its staging file with these changes and no others.
Anything a staging file sets that is not listed here carries over unchanged
(`kill_timeout`, health checks, `force_https`, always-on settings, ports,
mounts, build targets).

| Setting                                                                                                                             | Files                       | Staging value                                         | Production value                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`                                                                                                                               | all                         | `daisy-debate-staging[-role]`                         | `daisy-debate-production[-role]`                                                                                                              |
| `primary_region`                                                                                                                    | all                         | `ord`                                                 | ISSUE-1547                                                                                                                                    |
| `[[vm]]` size and memory                                                                                                            | all                         | staging's measured sizes                              | ISSUE-1548 (staging's sizes are the floor: they are what staging measured)                                                                    |
| `PUBLIC_APP_URL`                                                                                                                    | web, realtime, media worker | `https://beta.daisydebate.com`                        | ISSUE-1552                                                                                                                                    |
| `LIVEKIT_URL`, `LIVEKIT_PUBLIC_URL`                                                                                                 | web                         | the two staging LiveKit hostnames, paired by position | the production LiveKit hostnames, paired by position                                                                                          |
| `REALTIME_PUBLIC_URL`                                                                                                               | web                         | `wss://daisy-debate-staging-realtime.fly.dev/ws`      | the production realtime hostname                                                                                                              |
| `LIVEKIT_NODE_IP`                                                                                                                   | each LiveKit config         | that node's staging dedicated IPv4                    | the dedicated IPv4 allocated in step 6                                                                                                        |
| `OPERATOR_AUDIENCE`                                                                                                                 | web, admin                  | `daisy-web:staging`                                   | `daisy-web:production`                                                                                                                        |
| `OPERATOR_API_URL`                                                                                                                  | admin                       | `http://daisy-debate-staging.internal:8081`           | `http://daisy-debate-production.internal:8081`                                                                                                |
| `ADMIN_ORIGIN`                                                                                                                      | admin                       | `https://daisy-admin.tail51baf2.ts.net`               | ISSUE-1554                                                                                                                                    |
| `FLY_ORG`, `CLICKHOUSE_URL`, `SHIPPER_APPS`                                                                                         | log shipper                 | staging org, store and app list                       | `daisy-debate-production`, the production store, the production app list                                                                      |
| `MESSAGING_PRIVATE_GROUPS`                                                                                                          | web, realtime               | `"staging"`                                           | **removed** (production refuses it outside the staging apps)                                                                                  |
| `DAISY_RELEASE_FLAG_DEFAULT`                                                                                                        | web                         | `"enabled"`                                           | **removed** (refused unless the audience is `daisy-web:staging`, ADR 0118)                                                                    |
| `BROADCAST_CAPTURE`, `RECORDING_CAPTURE`, `BROADCAST_PUBLIC_ORIGIN`                                                                 | web                         | `"on"`, `"on"`, staging's public bucket               | **removed** until WATCH-H                                                                                                                     |
| `PREMIUM_BETA_GRANT`                                                                                                                | web                         | unset (defaults `true`)                               | `"false"` (DEC-247: beta-sourced analysis grants stop counting as Premium at launch)                                                          |
| `ROUND_BOT_WORKER_POLICY`, `AI_ROUND_BUSY_CAP`, `COMPETITIVE_PROVIDER_CONCURRENCY`, `ROUND_JUDGING_POLICY`, `ROUND_ANALYSIS_POLICY` | web                         | staging's capacity                                    | the same shape; capacities from ISSUE-1551. `bot-debates` stays closed (its flag), so bot capacity only serves overrides                      |
| `ASSISTANT_POLICY`                                                                                                                  | web                         | staging's Assistant budgets, no web requests          | the same shape; `prep-assistant` stays closed (its flag), and Prep's `externalCalls` rises only once Brave Search is approved and its key set |
| `SEARCH_INDEXING`                                                                                                                   | web                         | unset (closed)                                        | `open` only when production is meant to be found ([search indexing](production.md#search-indexing))                                           |
| comments naming staging decisions                                                                                                   | all                         | DEC-40, DEC-230, …                                    | the production 6PN decision and the issues above                                                                                              |

`fly.toml`'s `AUTH_TRUSTED_PROXIES = "127.0.0.1"` (web behind the gate) and
`fly.realtime.toml`'s `"gateway"` carry over unchanged: the trust boundary is
the machine's own gateway in either org ([client identity on Fly](deploy-staging.md#client-identity-on-fly-verify-on-every-deploy)).

## Secrets inventory

Every production secret, by name, app and owner. Values never appear here or
anywhere else in the repository. The **owner** column is the person who
creates the value and rotates it; for every production secret today that is
the owner (2witstudios), and no agent holds any of them.

| Secret                                                                                                                     | App                                     | What it is                                                                                | Source                                                  | Owner |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------- | ----- |
| `MIGRATION_DATABASE_URL`                                                                                                   | migrate only                            | `daisy_migrator`, the least-privilege schema owner (ADR 0080)                             | `fly postgres attach`, step 3                           | owner |
| `DATABASE_URL`                                                                                                             | web                                     | `daisy_web`, DML only                                                                     | Step 3 generated password                               | owner |
| `DATABASE_URL`                                                                                                             | realtime                                | `daisy_realtime`, SELECT on delivery tables                                               | Step 3 generated password                               | owner |
| `MEDIA_WORKER_DATABASE_URL`                                                                                                | media worker                            | `daisy_media_worker`                                                                      | Step 3 generated password                               | owner |
| `REDIS_URL`                                                                                                                | web, realtime                           | The private Upstash URL                                                                   | `fly redis status`, step 5                              | owner |
| `BETTER_AUTH_SECRET`                                                                                                       | web                                     | Session signing; client-id hash subkey                                                    | CSPRNG                                                  | owner |
| `RECIPIENT_HASH_SECRET`                                                                                                    | web                                     | Suppression ledger and per-recipient limits; distinct from the above (ADR 0044)           | CSPRNG                                                  | owner |
| `RESEND_API_KEY`                                                                                                           | web                                     | `sending_access`, scoped to the production sending domain                                 | Resend, step 8                                          | owner |
| `EMAIL_FROM`                                                                                                               | web                                     | Sender address on the verified production domain                                          | Step 8                                                  | owner |
| `RESEND_WEBHOOK_SECRET`                                                                                                    | web                                     | Resend webhook signing secret                                                             | Resend, step 8                                          | owner |
| `OPS_PROBE_TOKEN`                                                                                                          | web, and the prober (ISSUE-1550)        | Gates `/api/ops/alerts` and `/api/ops/metrics`                                            | CSPRNG                                                  | owner |
| `OPENROUTER_API_KEY`                                                                                                       | web, media worker                       | Transcription, AI judging, bot speech, Round analysis                                     | OpenRouter, production key (ISSUE-1553)                 | owner |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`                                                                                    | web                                     | The LiveKit pair                                                                          | Step 6 generated                                        | owner |
| `LIVEKIT_KEYS`                                                                                                             | each LiveKit node                       | `<key>: <secret>`, the same pair                                                          | Step 6 generated                                        | owner |
| `MEDIA_WORKER_SECRET`                                                                                                      | web, media worker                       | The worker's signed internal route                                                        | CSPRNG                                                  | owner |
| `OPERATOR_API_KEYS`                                                                                                        | web                                     | `kid:key`, the signed operator API (ADR 0079)                                             | CSPRNG, step 4                                          | owner |
| `OPERATOR_API_KEY_ID`, `OPERATOR_API_KEY`                                                                                  | admin                                   | The same key                                                                              | Step 4                                                  | owner |
| `ADMIN_MIGRATION_DATABASE_URL`                                                                                             | admin-migrate only                      | `daisy_admin_owner`                                                                       | Step 4 generated password                               | owner |
| `ADMIN_DATABASE_URL`                                                                                                       | admin                                   | `daisy_admin_app`                                                                         | Step 4 generated password                               | owner |
| `ADMIN_ATTEMPT_KEY`                                                                                                        | admin                                   | Sign-in attempt key                                                                       | CSPRNG                                                  | owner |
| `CLICKHOUSE_SHIPPER_PASSWORD`                                                                                              | clickhouse, log shipper                 | INSERT-only `daisy_shipper`                                                               | CSPRNG, step 12                                         | owner |
| `CLICKHOUSE_READER_PASSWORD`, `CLICKHOUSE_URL`                                                                             | clickhouse (password), admin (both)     | Read-only `daisy_admin_reader`                                                            | CSPRNG, step 12                                         | owner |
| `NATS_TOKEN`                                                                                                               | log shipper                             | Read-only **production** org token, at most 90 days                                       | `fly tokens create readonly -o daisy-debate-production` | owner |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`                                                                               | web                                     | Live restricted key and the live endpoint's signing secret                                | Stripe live, step 9 (BILL-H)                            | owner |
| `STRIPE_PREMIUM_PRICE_ID`, `STRIPE_PORTAL_CONFIGURATION_ID`                                                                | web                                     | Live Premium price and Portal configuration                                               | Stripe live, step 9                                     | owner |
| `STRIPE_CLUB_SEAT_PRICE_ID`, `STRIPE_CLUB_PORTAL_CONFIGURATION_ID`                                                         | web                                     | Optional group, all or none (Club seats, ADR 0148)                                        | Stripe live, only when `club-seats` opens               | owner |
| `STRIPE_HOST_EVENT_64_PRICE_ID`, `STRIPE_HOST_EVENT_UNLIMITED_PRICE_ID`                                                    | web                                     | Optional group, all or none (host events, ADR 0149)                                       | Stripe live, only when `host-tiers` opens               | owner |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT`                                                                                         | web, realtime                           | Server-side error capture                                                                 | Sentry production project, step 10 (PRIV-H)             | owner |
| `NEXT_PUBLIC_SENTRY_DSN`                                                                                                   | web                                     | Browser capture, written on `<html>` per request (ADR 0101)                               | Sentry, step 10                                         | owner |
| `SENTRY_AUTH_TOKEN`                                                                                                        | build secret only, the operator's shell | Source-map upload (`project:releases`, `org:read`)                                        | Sentry internal integration                             | owner |
| `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`, `POSTHOG_API_KEY`, `POSTHOG_PERSONAL_API_KEY`, `POSTHOG_PROJECT_ID` | web                                     | All five or none ([product analytics](product-analytics.md#configuration-and-activation)) | PostHog production project, step 10 (PRIV-H)            | owner |
| `BETA_NOTIFY_EMAIL`                                                                                                        | web                                     | The owner's digest address (personal data)                                                | Owner                                                   | owner |
| `SUPPORT_NOTIFY_EMAIL`, `LEAGUE_REQUEST_NOTIFY_EMAIL`                                                                      | web                                     | Where support messages and League requests go (personal data)                             | Owner (ISSUE-1540)                                      | owner |
| `ATTENDANCE_PUBLIC_PROBE`                                                                                                  | web                                     | The synthetic probe Round's ids and session (ADR 0067)                                    | ISSUE-1557, step 16                                     | owner |
| `PROFILE_PHOTO_BUCKET_*` (`ENDPOINT`, `NAME`, `REGION`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`)                              | web                                     | Private profile photo bucket (ADR 0143)                                                   | `fly storage create`, only after PROF-12 and PRIV-H     | owner |

GitHub holds **no** production secret. Staging's repository secrets
(`FLY_*_API_TOKEN`, `OPS_PROBE_TOKEN`, `SENTRY_AUTH_TOKEN`) stay staging's.
Production deploy tokens are created only if and when a production workflow
exists, which is a deploy-rail change for the owner to decide; until then
the operator deploys with their own authenticated flyctl session.

The Watch secrets (`EGRESS_CONFIG_BODY`, `BROADCAST_*`, `RECORDING_*`,
`AUDIENCE_PUBLISHER_DATABASE_URL`, the media Redis `REDIS_PASSWORD`, and
LiveKit's `REDIS_HOST`/`REDIS_PASSWORD`) are added only with Watch
([Adding Watch](#adding-watch-after-watch-h)).

## Vendor accounts

Each account belongs to the organisation, not to a person's personal
account, and each processor goes live only after PRIV-H records its region,
transfer safeguard and executed DPA in [compliance](compliance.md#processors).
Whether production gets its own account, its own project or only its own key
is ISSUE-1553; whichever the owner chooses, no staging credential may act on
production data.

| Vendor     | What production needs                                                                                                                               | Sign-off                                     |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Fly.io     | The `daisy-debate-production` organisation with billing, owned by the owner                                                                         | PRIV-H (Fly row)                             |
| Stripe     | A **live** account: business identity, payouts, tax registration, a live Premium product and price, a Portal configuration, a live webhook endpoint | BILL-H, PRIV-H                               |
| Resend     | A verified production sending domain and a `sending_access` key scoped to it; a webhook to the production host                                      | PRIV-H                                       |
| OpenRouter | A production API key with zero data retention for every model in the production policies                                                            | PRIV-H ("Confirm before launch")             |
| Sentry     | A production project (DSN), the `SENTRY_ENVIRONMENT` `production`, and the source-map token                                                         | PRIV-H                                       |
| PostHog    | A production project in the approved region (the staging activation used US Cloud project 699106), with its five values                             | PRIV-H (PostHog receipt covers staging only) |
| Tailscale  | The organisation's tailnet for the production admin node                                                                                            | PRIV-H (pending even on staging)             |
| Tigris     | Only with Watch or profile photos: buckets created by `fly storage create` in the production org                                                    | PRIV-H, WATCH-H or PROF-12                   |
| LiveKit    | None: self-hosted on Fly (`infra/livekit`), keys generated in step 6                                                                                | —                                            |
| beehiiv    | Not part of the production environment (newsletter, WAIT-1.2)                                                                                       | —                                            |

## Stand-up

Run the steps in order, in one shell session where a step says so, from the
repository root of a clean checkout of the candidate. Each step ends with its
verification; do not continue past a failed one.

### 1. Create the organisation

```sh
fly auth login
fly orgs create daisy-debate-production
```

Add the owner as the only member. Verify: `fly orgs list` shows it, and
`fly apps list -o daisy-debate-production` lists nothing.

### 2. Create the apps

Only after the 6PN decision in [Topology](#topology) is recorded:

```sh
for role in "" -migrate -realtime -media-worker -livekit -livekit-b -admin -admin-migrate -clickhouse -log-shipper; do
  fly apps create "$APP$role" --org "$ORG"
done
```

Postgres and Redis apps are created by their own commands below. Verify:
`fly apps list -o "$ORG"` shows exactly these apps and nothing from staging.

### 3. Participant Postgres and roles

Hosting, size, cluster size and backups are ISSUE-1549. If the answer is a
Fly Postgres machine as on staging, this is staging's step 2 with production
names; with a managed cluster, the role SQL is the same and only the host in
the URLs changes. The volume size and VM size come from ISSUE-1548/1549.

```sh
fly postgres create --name "$APP-db" --org "$ORG" --region "$REGION" \
  --vm-size <size> --volume-size <GB> --initial-cluster-size <n>

# The migration owner, attached to the migrator app only. Attach prints the new
# owner URL, password included, so its output is discarded and the password is
# replaced at once, in the same statement that reduces the role to the
# least-privilege owner (ADR 0080). The host is known: $APP-db.internal:5432.
fly postgres attach "$APP-db" -a "$APP-migrate" \
  --database-name daisy_debate_production --database-user daisy_migrator \
  --variable-name MIGRATION_DATABASE_URL >/dev/null 2>&1
MIG_PW="$(gen_hex)"
printf "ALTER ROLE daisy_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '%s';\n" "$MIG_PW" \
  | fly ssh console -a "$APP-db" \
      -C 'sh -c "psql -X -q -v ON_ERROR_STOP=1 postgres://postgres:\$OPERATOR_PASSWORD@localhost:5433/postgres"' >/dev/null 2>&1 \
  && echo reduced
printf 'MIGRATION_DATABASE_URL=postgres://daisy_migrator:%s@%s-db.internal:5432/daisy_debate_production?sslmode=disable\n' "$MIG_PW" "$APP" \
  | fly secrets import --stage -a "$APP-migrate"
unset MIG_PW
```

Create **every** runtime role before the first migration. The baseline's
guarded `CREATE ROLE` runs as `daisy_migrator`, which has no `CREATEROLE`, so
a missing role fails the first deploy. That includes the three Watch roles
even though Watch does not launch: they get `LOGIN` and no password, so
nothing can sign in as them until Watch is added.

```sh
WEB_PW="$(gen_hex)"; RT_PW="$(gen_hex)"; MW_PW="$(gen_hex)"
printf "CREATE ROLE daisy_web LOGIN PASSWORD '%s';\nCREATE ROLE daisy_realtime LOGIN PASSWORD '%s';\nCREATE ROLE daisy_media_worker LOGIN PASSWORD '%s';\nCREATE ROLE daisy_broadcast_worker LOGIN;\nCREATE ROLE daisy_recording_worker LOGIN;\nCREATE ROLE daisy_audience_publisher LOGIN;\nGRANT CONNECT ON DATABASE daisy_debate_production TO daisy_web, daisy_realtime, daisy_media_worker, daisy_broadcast_worker, daisy_recording_worker, daisy_audience_publisher;\n" \
  "$WEB_PW" "$RT_PW" "$MW_PW" \
  | fly ssh console -a "$APP-db" \
      -C 'sh -c "psql -X -q -v ON_ERROR_STOP=1 postgres://postgres:\$OPERATOR_PASSWORD@localhost:5433/daisy_debate_production"' >/dev/null 2>&1 \
  && echo created
DB="$APP-db.internal:5432/daisy_debate_production?sslmode=disable"
printf 'DATABASE_URL=postgres://daisy_web:%s@%s\n' "$WEB_PW" "$DB" | fly secrets import --stage -a "$APP"
printf 'DATABASE_URL=postgres://daisy_realtime:%s@%s\n' "$RT_PW" "$DB" | fly secrets import --stage -a "$APP-realtime"
printf 'MEDIA_WORKER_DATABASE_URL=postgres://daisy_media_worker:%s@%s\n' "$MW_PW" "$DB" | fly secrets import --stage -a "$APP-media-worker"
unset WEB_PW RT_PW MW_PW
```

Every app dials Postgres directly over 6PN (`<db>.internal:5432`), never
through `.flycast` (ISSUE-809). `sslmode=disable` is staging's setting over
6PN's WireGuard; whether production adds TLS on that hop is part of
ISSUE-1549. If `fly postgres attach` printed a different host or port, use
those and keep only the user and password different.

Verify: `fly secrets list -a "$APP-migrate"` shows only
`MIGRATION_DATABASE_URL`; `fly secrets list -a "$APP"` shows `DATABASE_URL`
and no `MIGRATION_DATABASE_URL`; the catalog shows `daisy_migrator` with
every cluster privilege false.

### 4. Admin database, roles and the operator key

The admin database runs on its **own** cluster in production, a production
gate in [ADR 0077](../decisions/0077-admin-app-architecture.md); where it runs
is ISSUE-1554. With a Fly Postgres machine, create it as in step 3
(`fly postgres create --name "$APP-admin-db" …`), then run staging's section 12
steps 1 to 3 with production names, in one shell, so the generated passwords
reach both apps ([deploy-staging §12](deploy-staging.md#12-admin-app-beta-h-adr-0077)):

```sh
OWN_PW="$(gen_hex)"; APP_PW="$(gen_hex)"
printf "CREATE ROLE daisy_admin_owner LOGIN PASSWORD '%s';\nCREATE ROLE daisy_admin_app LOGIN PASSWORD '%s';\nCREATE DATABASE daisy_admin OWNER daisy_admin_owner;\nREVOKE CONNECT, TEMPORARY ON DATABASE daisy_admin FROM PUBLIC;\nGRANT CONNECT ON DATABASE daisy_admin TO daisy_admin_owner, daisy_admin_app;\n" "$OWN_PW" "$APP_PW" \
  | fly ssh console -a "$APP-admin-db" \
      -C 'sh -c "psql -X -q -v ON_ERROR_STOP=1 postgres://postgres:\$OPERATOR_PASSWORD@localhost:5433/postgres"' >/dev/null 2>&1 \
  && echo created
ADB="$APP-admin-db.internal:5432/daisy_admin?sslmode=disable"
printf 'ADMIN_MIGRATION_DATABASE_URL=postgres://daisy_admin_owner:%s@%s\n' "$OWN_PW" "$ADB" \
  | fly secrets import --stage -a "$APP-admin-migrate"
printf 'ADMIN_DATABASE_URL=postgres://daisy_admin_app:%s@%s\nADMIN_ATTEMPT_KEY=%s\n' "$APP_PW" "$ADB" "$(gen_b64url)" \
  | fly secrets import --stage -a "$APP-admin"
unset OWN_PW APP_PW

KID=k$(date -u +%Y%m%d); KEY="$(gen_b64url)"
printf 'OPERATOR_API_KEYS=%s:%s\n' "$KID" "$KEY" | fly secrets import --stage -a "$APP"
printf 'OPERATOR_API_KEY_ID=%s\nOPERATOR_API_KEY=%s\n' "$KID" "$KEY" | fly secrets import --stage -a "$APP-admin"
unset KEY
```

Verify from the admin cluster's catalog that `daisy_admin_app` and
`daisy_admin_owner` have no superuser, `CREATEROLE` or `CREATEDB`, and from
the participant cluster that no participant role can `CONNECT` to
`daisy_admin` (it is not on that cluster at all).

### 5. Redis

The plan and replicas are ISSUE-1548. Staging's command, with production
names (the ProdPack prompt must be answered explicitly without a TTY):

```sh
fly redis create --org "$ORG" --region "$REGION" --name "$APP-redis" \
  --disable-eviction --plan "<plan>" --enable-prodpack=<true|false> [--no-replicas | --replica-regions <regions>]
# The status table's "Private URL" carries the password: capture it, never display it.
status_file=$(mktemp)
fly redis status "$APP-redis" > "$status_file"
REDIS_URL_VALUE=$(grep -Eo 'rediss?://[^[:space:]]+' "$status_file")
rm -f "$status_file"
for app in "$APP" "$APP-realtime"; do
  printf 'REDIS_URL=%s\n' "$REDIS_URL_VALUE" | fly secrets import --stage -a "$app"
done
unset REDIS_URL_VALUE
```

Eviction stays disabled: Redis holds namespaced
keys with expiry, and an evicted rate-limit or nonce key is a security bug.
Verify: both apps list `REDIS_URL` (staged).

### 6. LiveKit nodes

Each node is its own app because a dedicated IPv4 belongs to an app and every
machine advertises it (deploy-staging §11, "LiveKit on Fly"). The node count
is ISSUE-1548.

```sh
for node in livekit livekit-b; do
  fly ips allocate-v4 -a "$APP-$node" --yes   # dedicated IPv4 (UDP needs it); write it to that config's LIVEKIT_NODE_IP
  fly ips allocate-v6 -a "$APP-$node"
done
KEY="API$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString("hex"))')"
SECRET="$(gen_hex)"
for node in livekit livekit-b; do
  printf 'LIVEKIT_KEYS=%s: %s\n' "$KEY" "$SECRET" | fly secrets import --stage -a "$APP-$node"
done
MWS="$(gen_b64url)"
printf 'LIVEKIT_API_KEY=%s\nLIVEKIT_API_SECRET=%s\nMEDIA_WORKER_SECRET=%s\n' "$KEY" "$SECRET" "$MWS" | fly secrets import --stage -a "$APP"
printf 'MEDIA_WORKER_SECRET=%s\n' "$MWS" | fly secrets import --stage -a "$APP-media-worker"
unset KEY SECRET MWS
```

The allocated IPv4 addresses go into the production LiveKit configs'
`LIVEKIT_NODE_IP` in the configs PR (they are not secret). If the addresses
were allocated after that PR merged, land a follow-up config change first:
never deploy a node advertising another node's address.

LiveKit's `REDIS_HOST`/`REDIS_PASSWORD` (the media Redis) are Watch's
(BCAST-2) and are not set at launch.

### 7. Domains and certificates

The public origin and the realtime and LiveKit hostnames are ISSUE-1552.
Decide them before the first passkey is enrolled: the WebAuthn RP ID is
`PUBLIC_APP_URL`'s hostname, and passkeys registered under one hostname stop
working under another (deploy-staging, "Passkey RP hostname stability").

```sh
fly certs add <public host> -a "$APP"
fly certs show <public host> -a "$APP"     # prints the DNS records to create
```

Create the DNS records it prints at the domain's registrar, then wait until
`fly certs show` reports the certificate issued. Repeat for a custom realtime
or LiveKit hostname if ISSUE-1552 chooses one; the fly.dev hostnames need no
certificate step. `PUBLIC_APP_URL` must be HTTPS: production config refuses
anything else.

Verify: `curl -sSI https://<public host>/api/health/live` answers over a valid
certificate after the first deploy (step 14).

### 8. Mail sender and webhook

Staging's steps 4 and 5, against the production host. The sending domain and
whether it is a separate Resend account are ISSUE-1553.

1. In Resend, add and verify the production sending domain. Choose
   `EMAIL_FROM` on it (never `onboarding@resend.dev`, which delivers only to
   the account owner).
2. Create the API key with `sending_access` scoped to that domain, output
   redirected to a `mktemp` file and piped into `fly secrets import`
   ([safe pattern](secret-rotation-rehearsal.md#safe-pattern)); never
   `full_access`.
3. Create the webhook to `https://<web app>.fly.dev/api/webhooks/resend`
   (the Fly hostname, as staging; it is signature-verified), subscribed to
   `email.sent`, `delivery_delayed`, `delivered`, `failed`, `bounced` and
   `complained`. Production refuses to boot without its signing secret, so
   create it before the first deploy. Read the secret with
   `resend webhooks rotate-signing-secret <id> --json` into a `mktemp` file,
   never `resend webhooks get` to the terminal.

Verify in step 14: a magic-link sign-in to a real inbox is delivered and the
log shows the applied webhook event.

### 9. Stripe live (BILL-H)

Run this step only after BILL-H records the live account, tax registration,
counsel-reviewed Terms and refund policy, and the minors ruling. Until then,
skip it: with no Stripe setting the app boots with billing disabled. Add the
values later with `fly secrets import` without `--stage`, which rolls the web
machines. The webhook ingress is
`POST /api/webhooks/stripe` ([billing webhooks](billing-webhooks.md)); with
all Stripe settings absent it answers 404 and the invite gate carries on.

1. In the live Stripe account create the Premium product and its monthly
   USD 10 launch price with lookup key `daisy_premium_monthly_usd_10`
   (ADR 0941, DEC-514), and the Customer Portal configuration (cancel at
   period end and payment-method update on). Checkout refuses any other
   price.
2. Create a restricted live key (`rk_live_…`) with only what Checkout,
   Portal, subscriptions, invoices, refunds and customer deletion need.
   Invoices needs **Write**: closure cleanup finalizes and voids a closed
   account's uncollected renewal (ISSUE-1588). An existing key with Invoices:
   Read must be given Write before this release; without it the cleanup
   reports `billing.cleanup.failed` and the account stays owed.
3. Register the live webhook endpoint `https://<public host>/api/webhooks/stripe`
   for exactly: `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`, `checkout.session.expired`,
   `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `customer.deleted`, `invoice.paid`,
   `invoice.payment_failed`, `invoice.payment_action_required`,
   `refund.created`, `refund.updated`, `refund.failed` (the types the
   ingress routes). Pin the endpoint to the API version the code pins
   ([billing native](billing-native.md), `2026-10-28.endive`).
4. Stage the four required values together, from the dashboard into
   `fly secrets import --stage -a "$APP"`: `STRIPE_SECRET_KEY`,
   `STRIPE_WEBHOOK_SECRET`, `STRIPE_PREMIUM_PRICE_ID`,
   `STRIPE_PORTAL_CONFIGURATION_ID`. A partial set refuses startup by design.
   The Club and host-event groups stay unset until their flags open.
5. Turn on Stripe's customer emails, which are Daisy's only billing mail
   ([billing native](billing-native.md#money-journey-qualification-launch-4)):
   successful payments and refunds (Settings › Business › Customer emails),
   failed card payments (Revenue recovery › Emails) and upcoming renewals
   (Settings › Billing › Subscriptions and emails). The checkout confirmation
   promises a receipt.

The mode follows the key: a live key makes billing `live`, and a verified
event whose mode differs from the configured mode is refused. Nothing here
opens Checkout: `premium-checkout` and `pricing-page` are release flags
([Launch](#launch-the-invite-gate-and-release-flags)). Live money is proven
only by a real purchase after launch; staging's test-mode qualification is
LAUNCH-4.

### 10. Sentry and PostHog (PRIV-H)

Only after PRIV-H records each; until then skip it, and add the values later
as in step 9. Stage on web: `SENTRY_DSN`,
`SENTRY_ENVIRONMENT=production`, `NEXT_PUBLIC_SENTRY_DSN`, and the five
PostHog values as a set; on realtime: `SENTRY_DSN` and `SENTRY_ENVIRONMENT`.
Unset, each adapter stays inert and the CSP names no vendor host
([ADR 0037](../decisions/0037-error-tracking-and-product-analytics.md)).
`SENTRY_AUTH_TOKEN` is never a Fly secret: it stays in the operator's shell and
reaches the image build as a BuildKit secret ([Releasing a candidate](#releasing-a-candidate)).

### 11. The remaining web secrets

In one shell, as staging's step 5, with no value on a command line:

```sh
OPS="$(gen_hex)"
printf 'BETTER_AUTH_SECRET=%s\nRECIPIENT_HASH_SECRET=%s\nOPS_PROBE_TOKEN=%s\n' "$(gen_hex)" "$(gen_hex)" "$OPS" \
  | fly secrets import --stage -a "$APP"
# Before unset: pipe "$OPS" into the production prober's secret store, the way
# ISSUE-1550 records (never a GitHub repository secret an agent's workflow can read).
# <prober hand-off, from ISSUE-1550>
unset OPS
```

Then stage, from the owner's sources: `RESEND_API_KEY`, `EMAIL_FROM`,
`RESEND_WEBHOOK_SECRET` (step 8), `OPENROUTER_API_KEY` on web and on the media
worker, and the owner's addresses `BETA_NOTIFY_EMAIL`,
`SUPPORT_NOTIFY_EMAIL` and `LEAGUE_REQUEST_NOTIFY_EMAIL` (ISSUE-1540).

Verify: `fly secrets list` on each app shows the names staged for it so far,
and no `MIGRATION_DATABASE_URL` anywhere but the migrator. The full
[inventory](#secrets-inventory) check comes after step 12, less any group
deliberately skipped (Stripe, Sentry, PostHog, the attendance probe, profile
photos).

### 12. Log store and shipper (DEC-252, DEC-253)

The staging [log pipeline rollout](log-pipeline.md#first-rollout), repeated in
the production org with its own store, passwords and read-only org token, and
without a CLI argument holding a value:

```sh
fly volumes create clickhouse_data -a "$APP-clickhouse" --region "$REGION" \
  --size 10 --scheduled-snapshots=false --yes
SHIP="$(gen_b64url)"; READ="$(gen_b64url)"
printf 'CLICKHOUSE_SHIPPER_PASSWORD=%s\nCLICKHOUSE_READER_PASSWORD=%s\n' "$SHIP" "$READ" | fly secrets import --stage -a "$APP-clickhouse"
printf 'CLICKHOUSE_SHIPPER_PASSWORD=%s\n' "$SHIP" | fly secrets import --stage -a "$APP-log-shipper"
printf 'CLICKHOUSE_URL=http://%s-clickhouse.internal:8123\nCLICKHOUSE_READER_PASSWORD=%s\n' "$APP" "$READ" | fly secrets import --stage -a "$APP-admin"
unset SHIP READ
printf 'NATS_TOKEN=%s\n' "$(fly tokens create readonly -o "$ORG" -n log-shipper-production -x 2160h)" \
  | fly secrets import --stage -a "$APP-log-shipper" >/dev/null
```

The read-only org token can read every app's logs and config in the
production org; that is why it lives only on the 6PN-only shipper. Scheduled
snapshots stay off so no copy outlives the 28-day TTL. The volume size is
staging's; resize it from ISSUE-1551's load if needed. Record the token's
expiry date in the owner's calendar: it must be rotated within 90 days.

### 13. First deploy

From a clean `git archive` of the candidate SHA (see [Releasing a candidate](#releasing-a-candidate),
step 3, which sets `CANDIDATE`, `BUILD_DIR` and `SENTRY_AUTH_TOKEN`). The order is staging's
workflow order, with the production configs:

```sh
CHECKOUT=$(pwd)   # the installed checkout; repository scripts run from here
cd "$BUILD_DIR"
v=(--build-arg APP_VERSION="${CANDIDATE:0:7}" --build-arg GIT_COMMIT="$CANDIDATE")
# 0. The web image (the Dockerfile's default target), built once for the migrator
#    and web. The Sentry upload token is an environment-sourced BuildKit secret, so
#    its value never reaches a command line; with no token, drop the --secret flag.
fly auth docker
MIGRATE_IMAGE="registry.fly.io/$APP-migrate:$CANDIDATE"; WEB_IMAGE="registry.fly.io/$APP:$CANDIDATE"
docker build --platform linux/amd64 -f apps/web/Dockerfile "${v[@]}" \
  --secret id=SENTRY_AUTH_TOKEN,env=SENTRY_AUTH_TOKEN -t "$MIGRATE_IMAGE" -t "$WEB_IMAGE" .
docker push "$MIGRATE_IMAGE"; docker push "$WEB_IMAGE"
# 1. Migrate (release command only, no machines). A failure stops here.
fly deploy -c <production fly.migrate> --image "$MIGRATE_IMAGE" --update-only
# 2. LiveKit nodes: always one machine per node app.
fly deploy -c <production fly.livekit> --local-only --ha=false --env LIVEKIT_SOURCE_COMMIT="$CANDIDATE"
fly deploy -c <production fly.livekit-b> --local-only --ha=false --env LIVEKIT_SOURCE_COMMIT="$CANDIDATE"
# 3. Realtime, web, the capture worker: machine counts from ISSUE-1548.
fly deploy -c <production fly.realtime> --local-only <--ha per ISSUE-1548> "${v[@]}"
fly deploy -c <production fly.toml> --image "$WEB_IMAGE" <--ha per ISSUE-1548>
fly deploy -c <production fly.media-worker> --local-only <--ha per ISSUE-1548> "${v[@]}"
# 4. Log store (one node on one volume), then shipper; never an address.
fly deploy -c <production fly.clickhouse> --local-only --ha=false --no-public-ips --env CLICKHOUSE_SOURCE_COMMIT="$CANDIDATE"
fly deploy -c <production fly.log-shipper> --local-only --ha=false --no-public-ips "${v[@]}"
# 5. Admin migrator; the admin machine itself is bootstrapped in step 15.
fly deploy -c <production fly.admin-migrate> --local-only --update-only "${v[@]}"
```

Without `--ha=false`, a first `fly deploy` creates two machines
([deploy-staging §6](deploy-staging.md#6-first-deploy)). That is never right
for a LiveKit node, whose app's dedicated IPv4 is advertised by every machine
in it, or for the log store, a single node on its one volume: both always
pass `--ha=false`. More LiveKit capacity is another node app
(`scripts/livekit-node-config.ts`, [deploy-staging §11](deploy-staging.md#11-live-rounds-livekit-realtime-and-the-capture-worker-issue-528)),
never a second machine. ISSUE-1548 sets the machine counts of web, realtime
and the media worker only, and at least two web machines if it confirms
rolling web deploys. Every image is built on the operator machine: the
`--local-only` deploys and the `docker build` above, which is the same
Dockerfile target the staging workflow builds for its migrator and web steps.

Expected failures that mean a configuration step was skipped, never a reason
to weaken anything: "Production refuses a DATABASE_URL role that …" (web or
realtime holds a schema-altering role), "Invalid server configuration:
MIGRATION_DATABASE_URL" (the owner credential reached the wrong app),
"Required for billing" (a partial Stripe set), "The release flag default is
staging-only", "Private groups are staging-only".

### 14. Verify

The staging step 7 checks, against production, plus the identity and
security proofs staging runs after every deploy:

```sh
curl -sS https://<public host>/api/health/live
curl -sS https://<public host>/api/health/ready
curl -sS https://<realtime host>/health/ready
curl -sS https://<livekit host>/                 # "OK", each node
fly machines list -a "$APP-migrate"              # no machines
fly ips list -a "$APP-clickhouse"; fly ips list -a "$APP-log-shipper"; fly ips list -a "$APP-admin"   # no address
fly logs -a "$APP" --no-tail | grep '"event":"flags.release_default"'   # source "catalogue", never "environment"
fly logs -a "$APP-log-shipper" --no-tail | grep logship.started
```

- **Image identity.** Every app built from `apps/web/Dockerfile` (web, the
  migrator's last release, realtime, the media worker, the log shipper, and
  admin once step 15 runs) has `GIT_COMMIT` = the candidate
  (`fly releases -a <app> --image`, and the `gitCommit` log field). LiveKit
  and the log store carry no `GIT_COMMIT`: their `LIVEKIT_SOURCE_COMMIT` and
  `CLICKHOUSE_SOURCE_COMMIT` name a SHA whose `infra/livekit` or
  `infra/clickhouse` and config match the candidate's. A green local build is
  not a deploy.
- **Sign-in.** A magic link to a real inbox is delivered, Resend shows it
  delivered, and `fly logs` shows the applied webhook event. This is also the
  check that proves Redis: web's readiness no longer waits on it (ADR 0973),
  and sign-in's limiter fails closed without it, so a wrong `REDIS_URL`
  fails here and logs `redis.command.failed`.
- **Client identity.** Run "Client identity on Fly" from
  [deploy-staging](deploy-staging.md#client-identity-on-fly-verify-on-every-deploy)
  against the production host: two networks give two `clientIdHash` values,
  and forged `X-Forwarded-For`/`Fly-Client-IP` headers never change it. Check
  the start-up log for `ingress.trusted_proxy.unresolved`.
- **Security probe.** `bun scripts/staging-security-probe.ts --url https://<public host> --app "$APP"`:
  HTTPS redirect, no credentialed wildcard CORS, no shared-cached account
  response, refused cross-origin state change.
- **Search.** Every response carries `X-Robots-Tag: noindex, nofollow` unless
  `SEARCH_INDEXING=open` was deliberately set.
- **Stripe.** The live endpoint shows a successful test delivery from the
  dashboard (a 204 means a verified hint was persisted or ignored, never that
  access was granted).
- **Prober.** The production prober (ISSUE-1550) reaches `/api/ops/alerts`
  with `200`, and a wrong token gets `401`.

### 15. Private admin and the first operator enrolment

Only after PRIV-H records Tailscale (the [human processor gate](private-admin.md#human-processor-gate-before-live-activation)).
A new app has no old machine, so this is staging's "Fresh app bootstrap"
([deploy-staging §12](deploy-staging.md#12-admin-app-beta-h-adr-0077)), never
the clone procedure:

1. Build and push the admin image from the candidate archive
   (`--target admin`, `linux/amd64`, `APP_VERSION`/`GIT_COMMIT` build args),
   and record its `registry.fly.io/…@sha256:…` digest
   ([private admin](private-admin.md#initial-volume-adoption-parent-executes-before-main-merge)
   shows the build).
2. `fly volumes create admin_tailscale_state -a "$APP-admin" --region "$REGION" --size 1`
   (encryption is the default; never `--no-encryption`).
3. `fly machine run "<digest>" -c <production fly.admin> -a "$APP-admin" --name daisy-admin-private --region "$REGION" --vm-size shared-cpu-1x --vm-memory 512 --volume "<volume id>:/var/lib/tailscale" --restart on-failure --metadata fly_platform_version=v2 --metadata fly_process_group=app`
   with the production `ADMIN_ORIGIN`, `ADMIN_HOST=127.0.0.1`,
   `ADMIN_PORT=8080`, `OPERATOR_API_URL` and `OPERATOR_AUDIENCE` as `--env`.
   No port or service flags: verify no public service or IP and exactly one
   managed machine with the volume.
4. Register the node privately, as the owner, with the exact production
   tailnet hostname (ISSUE-1554):
   [one-time interactive registration](private-admin.md#one-time-interactive-registration-parent-and-owner).
   The login URL is shown only in the owner's private session.
5. Enrol the first operator. The database is new and has no owner, so the
   initial enrolment takes no mode flag:

   ```sh
   fly ssh console -a "$APP-admin"
   # inside, privately, when the owner is ready:
   cd /app/apps/admin && bun src/scripts/operator-enroll.ts --name owner
   ```

   The one-use, 15-minute link carries its token in the fragment: deliver it
   to the owner privately, never through logs, chat, a PR or PageSpace. The
   owner opens it on the tailnet-connected device, creates the passkey with
   the real biometric prompt, signs in and opens Pending. Never use
   `--replace` for setup; `--additional` adds a second device later.

6. From then on, admin deploys use the single-target preflight
   ([steady-state deploy](private-admin.md#steady-state-deploy-renewal-and-recovery)).
   The selector runs from the installed checkout (`CHECKOUT`, the directory
   step 13 started from), the deploy from `$BUILD_DIR`:

   ```sh
   admin_machines=$(mktemp); admin_volumes=$(mktemp)
   fly machine list -a "$APP-admin" --json > "$admin_machines"
   fly volumes list -a "$APP-admin" --json > "$admin_volumes"
   admin_target=$(bun "$CHECKOUT/scripts/admin-deploy-target.ts" "$admin_volumes" < "$admin_machines")
   rm -f "$admin_machines" "$admin_volumes"
   [ -n "$admin_target" ] || { echo "Cannot select one persistent admin machine; refusing deployment" >&2; exit 1; }
   cd "$BUILD_DIR" && fly deploy -c <production fly.admin> --local-only --ha=false --no-public-ips \
     --only-machines "$admin_target" --strategy immediate \
     --build-arg APP_VERSION="${CANDIDATE:0:7}" --build-arg GIT_COMMIT="$CANDIDATE"
   ```

Verify: on the tailnet, anonymous `/accounts` redirects to sign-in; off the
tailnet and on the Fly hostname the admin app is unreachable; a signed-in
owner sees Pending, and web logs `operator.command.applied` for the first
operator command. Keep node-key expiry on and put its date in the owner's
calendar.

### 16. Attendance probe

Competitive maintenance infers no absence while availability is unhealthy,
and availability is healthy only while the public check-in probe succeeds
(ADR 0067). Without `ATTENDANCE_PUBLIC_PROBE`, on-time speakers are still
credited and Rounds still complete, but an absent speaker postpones until the
cutoff and the Round ends with no winner ([attendance probe](attendance-probe.md)).

The only fixture tool, `apps/web/scripts/staging-attendance-probe.ts`,
refuses every app but staging, so production needs a guarded equivalent
first (ISSUE-1557). It creates three synthetic, admitted members in
production, which is a production data action under the owner's sign-off.
Until it exists, production launches without absence inference and the
go/no-go checklist says so.

## Launch: the invite gate and release flags

**The invite gate is on from the first deploy.** A fresh database has no
instance running a pre-gate binary, so ADR 0075's "production needs its own
cutover decision" has nothing to cut over: every web and realtime instance
enforces the gate from its first start. Every new sign-up waits on `/beta`
until the operator approves it in the admin app (Accounts → Pending), or a
preapproved email claims its grant ([private admin, preapproved emails](private-admin.md#preapproved-emails)).
There is no way to turn the gate off by configuration; ending the beta is a
later forward migration (ADR 0075).

**Release flags keep their safe defaults** (all off) because production
never sets `DAISY_RELEASE_FLAG_DEFAULT`. The startup log line
`flags.release_default` must read `source: catalogue`. The catalogue
(`apps/web/src/features/flags/catalogue.ts`) at launch:

| Flag                | Opens                                          | At launch                                               |
| ------------------- | ---------------------------------------------- | ------------------------------------------------------- |
| `pricing-page`      | `/pricing` and the links to it                 | Opened by the owner once pricing is approved (LAUNCH-5) |
| `premium-checkout`  | Hosted Checkout                                | Opened by the owner after BILL-H (billing on, DEC-513)  |
| `bot-debates`       | Train and bot seats                            | Closed (held back, #921); per-account overrides only    |
| `bot-interjections` | Bots' points of information (`bot-debates`)    | Closed; frozen per Round at Start round (BOTI-6)        |
| `daisy-tab`         | Daisy Tab                                      | Closed unless the owner releases Tab                    |
| `parental-controls` | Parental controls                              | Closed unless the owner releases it                     |
| `host-tiers`        | `/host` and event upgrades (needs `daisy-tab`) | Closed; its Stripe group stays unset                    |
| `club-seats`        | Start a Club                                   | Closed; its Stripe group stays unset                    |
| `league-requests`   | League Talk to us                              | Closed unless the owner opens it                        |

Opening a flag means storing state `enabled` through the signed operator
route `/operator/v1/flags/<key>/state`. That route has no supported caller:
the admin app has no Flags page yet, and FLAGS-10 switches a flag off only.
How the owner opens `pricing-page` and `premium-checkout` in production is
ISSUE-1555; whichever it is, the production operator key never leaves the
owner. Any flag can be closed again at once by storing `disabled` or
`killed`.

## Releasing a candidate

Production never deploys from a merge. A human promotes one exact candidate.

1. **Choose the candidate.** A full 40-character SHA on main that is green on
   CI gate, Playwright E2E and Isolated Room Launch E2E at that exact SHA, that
   staging is running (`fly releases -a daisy-debate-staging --image` and the
   `gitCommit` log field), and that has passed its staging checks. Read every
   migration between the production SHA and the candidate: from the first
   production data they must be forward-only and expand/contract (ADR 0023,
   DEC-304), and a contract step ships only once no instance runs the older
   binary.
2. **Hold for live Rounds.** As staging's deployment hold
   ([deploy-staging §11](deploy-staging.md#11-live-rounds-livekit-realtime-and-the-capture-worker-issue-528)):
   count the live Rounds on the active database (see [Secret rotation](#secret-rotation)
   for reading its name):

   ```sh
   echo "select count(*) from rounds where status in ('opening', 'active');" \
     | fly ssh console -a "$APP-db" \
         -C 'sh -c "psql -X -q postgres://postgres:\$OPERATOR_PASSWORD@localhost:5433/<active database>"'
   ```

   If it
   is not zero, wait. Count again immediately before each step that restarts
   a LiveKit node or a single-machine service. If it cannot wait, say so on
   the Incidents channel first, naming the Rounds, because their calls will
   end. Nothing yet stops a Round from starting between the last count and
   the restart, so that short window is accepted, and stated, until an
   admission pause exists (ISSUE-1558).

3. **Build from the exact source**, never a working tree:

   ```sh
   CANDIDATE=<full sha>
   BUILD_DIR=$(mktemp -d)
   git archive "$CANDIDATE" | tar -x -C "$BUILD_DIR"
   read -rs SENTRY_AUTH_TOKEN; export SENTRY_AUTH_TOKEN   # paste at the prompt; may be empty
   ```

   The production org cannot pull staging's registry and must not, so the
   candidate is rebuilt in production from the same SHA; the deployed
   `GIT_COMMIT` is the proof that it is the same source.

4. **Deploy in order**, as [step 13](#13-first-deploy): the migrator first,
   then every app built from `apps/web/Dockerfile` (each image carries the
   candidate's `GIT_COMMIT`). LiveKit and the log store redeploy only when
   `infra/livekit` or their configs, or `infra/clickhouse` or its config,
   changed since the SHA they run (`LIVEKIT_SOURCE_COMMIT` and
   `CLICKHOUSE_SOURCE_COMMIT` on their machines, the rule `deploy-staging.yml`
   applies), always with `--ha=false`, because a LiveKit redeploy ends every
   live call. Admin deploys use the single-target preflight. Each built
   app's release runs its configuration check first. A refusal fails that
   deploy, names only the missing or malformed keys, and replaces no
   machine. If a named key is a Fly secret, stage the fix as
   [deploy-staging](deploy-staging.md#changing-configuration) describes,
   and deploy that app again: `fly secrets import --stage` for a key that
   is missing or malformed, and `fly secrets unset --stage` for a key the
   app must not hold, such as `MIGRATION_DATABASE_URL` on any app but the
   migrator, or a key the new schema refuses. Importing a forbidden key
   again leaves it present, so the retry fails the same way. If a named key
   is set in the app's fly config `[env]`, the candidate itself is wrong.
   Never mask it with a secret of the same name. Fix the value in a new
   commit on main and promote that new candidate once it qualifies
   (step 1). Stage every secret the candidate's PRs name before you start.
   A refusal leaves staged secrets staged, on the refused app and on every
   app after it in the order, and Fly applies them to the next machine that
   starts. If you stop there, first restore a configuration its running
   release accepts on every app that still runs an older release, not only
   the refused one.
5. **Verify** as [step 14](#14-verify), then post the promoted SHA on the
   Delivery channel (the SHA only, nothing else from production).

Before every promotion, keep the image reference each app runs now
(`fly releases -a <app> --image`): it is the rollback target.

## When a component dies

Web, PostgreSQL, realtime and the media worker each run as one machine on
staging, and Redis is one Upstash database. Production's counts are
ISSUE-1548. Until those answers give a component a second machine, its death
is an outage, and a live Round does this ([failure drills](failure-drills.md) has the whole table, the CI proofs
and the owner's drills):

- **PostgreSQL or web.** Members see "Reconnecting to the round". The floor
  guard closes every microphone within 11 s (ADR 0943). The Round **pauses**
  from the lapse, 5 s after web last renewed its governance (ADR 0968). If
  web governs again within 90 s of the lapse, the Round **resumes** after a
  5 s countdown with the lost time returned. Later than that, it **ends** as
  the platform's: refunded, no outcome, no rating. Nobody forfeits. A
  production web deploy over a single machine is this outage. Deploy web
  with a second machine (rolling) or between Rounds.
- **Realtime.** The Round **continues** untouched. Pages read it every 5 s and
  reconnect within 30 s of realtime's return.
- **Redis.** The Round **continues** untouched, whether Redis is gone,
  stalled or emptied (ADR 0973). Each Redis command is refused after 3 s, the
  Round's routes count their budget in each web process meanwhile, and web
  stays ready. What Redis held is rebuilt by its writers within 20 s of its
  return: capture's heard reports within 10 s, presence within 20 s,
  rate-limit windows at once. Logs: `round.budget.degraded`, then
  `round.budget.restored`.
- **The media worker.** The Round **continues**: members still hear each
  other. The transcript is lost from the capture worker's death until a new
  worker takes each session over (its 15 s lease, then discovery within 1 s),
  and that speech is the platform's. If it is over 5% of the Round's speech,
  the Round **ends** as the platform's (`capture_shortfall`): no outcome, no
  rating, refunded, and the receipt says why. Within it, the AI judge rules.
  The recording worker builds after the Round and retries; the broadcast
  worker's death stalls the public stream for up to its 30 s lease. Neither
  touches the Round.

For a production outage: post on the Incidents channel, bring the machine
back (`fly machine start`), and check `round.incident.opened` and
`round.incident.ended` against the rule above. A Round that ended as the
platform's has already been refunded.

## Rollback

flyctl has no rollback subcommand; redeploy the previous image
([deploy-staging §8](deploy-staging.md#8-rollback)):

```sh
fly releases -a <app> --image          # the prior release's image
fly deploy -c <production config> --image <prior-image-ref>   # plus --ha=false for a LiveKit node or the log store
```

Roll back every app the promotion changed, not only web: a web-only rollback
leaves workers on a different binary. Never redeploy the migrator to roll
back: schema changes are forward-only, so rolling back across a migration is
safe only when that migration was the expand half of an expand/contract
change. Otherwise roll forward with a fix. The invite gate's activation is
forward-only too (ADR 0075). Verify as step 14.

## Restore

The mechanics are the [restore rehearsal](restore-rehearsal.md), which proves
dump, restore into an isolated database, relationship checks and the
post-restore invalidation on staging. Backup method, frequency, where copies
live, and the RPO and RTO are ISSUE-1549; until they are answered, production
has no backup beyond what its Postgres hosting provides, and that is a
go/no-go item.

For a production restore:

1. Create the target as an isolated database whose name contains `restore`,
   never over `daisy_debate_production`, on a cluster where the runtime roles
   exist: `createdb -O daisy_migrator <restored db>`, so the migration owner
   owns it as it owns the original. A single-database dump carries no
   database-level grant, and `createdb` leaves PostgreSQL's default PUBLIC
   access, so first `REVOKE CONNECT, TEMPORARY ON DATABASE <restored db> FROM PUBLIC;`,
   then grant `CONNECT` to the six runtime roles as
   [step 3](#3-participant-postgres-and-roles) does. Then `pg_restore` into it
   with ownership and privileges kept: the rehearsal's
   `--no-owner --no-privileges` is only for a copy with no roles.
2. Check row counts and foreign-key joins against the source, as the
   rehearsal does.
3. **Before it takes traffic**, invalidate pre-restore authentication: delete
   every `session` and `verification` row in one transaction behind a
   `current_database()` guard naming the restored database (the rehearsal's
   "On staging" procedure), and clear the auth rate-limit keys
   (`SCAN MATCH <namespace>:v1:rl:*`, then `UNLINK`) on the Redis it will use.
   Use `DELETE`, never `TRUNCATE`: the session delete trigger closes connected
   sockets ([database operations](database.md#session-deletes-and-the-revocation-trigger)).
4. Repoint **every** credential that names the database, in one session. No
   one holds the current passwords (each was generated, imported and unset),
   so each role gets a new one: over SSH, `ALTER ROLE <role> PASSWORD '<new>'`
   with a fresh `gen_hex` value, piped as step 3 pipes its SQL, then
   `fly secrets import` of a URL naming the restored database. Do the
   migrator's `MIGRATION_DATABASE_URL` (`daisy_migrator`) first, then web's
   and realtime's `DATABASE_URL` and the media worker's
   `MEDIA_WORKER_DATABASE_URL`. The migrator reads its
   own URL (`readMigrationConfig` in `packages/db/scripts/migrate.ts`), so a
   migrator left on the old database would migrate it while the next release
   runs against the unmigrated restored copy. Verify with
   `fly secrets list` on each app (digests change), then as step 14. From
   here on the restored database is the **active database**: every later
   `current_database()` guard and `psql -d` target names it, never
   `daisy_debate_production`.
5. If the admin database was lost too, restore it the same way on its own
   cluster (with the same PUBLIC revoke) and repoint both `ADMIN_MIGRATION_DATABASE_URL` (admin-migrate) and
   `ADMIN_DATABASE_URL` (admin).

Every restore is a production data action under the owner's sign-off.

## Secret rotation

Every rotation follows the [secret-rotation rehearsal](secret-rotation-rehearsal.md)
with `-a` naming the production app, and the **active database** in every
`current_database()` guard and `psql -d` target. That is
`daisy_debate_production` until a restore moves production. Read it from the
web app rather than assume it, printing only the name, never the URL:

```sh
fly ssh console -a "$APP" -C "bun -e 'console.log(new URL(process.env.DATABASE_URL).pathname.slice(1))'"
```

A rotation imports without `--stage`, which rolls that app's machines at
once. A value two or more apps share (the LiveKit pair, `MEDIA_WORKER_SECRET`,
`CLICKHOUSE_*_PASSWORD`) is staged on each app in one session, then applied
app by app with `fly secrets deploy -a <app>`; staging alone changes nothing
that runs. Rotation is always forward: Fly cannot return a value, and there
is nothing to roll back to.

| Secret                                        | Procedure                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`                          | [Planned and emergency](secret-rotation-rehearsal.md#better_auth_secret); emergency also deletes every `session` row behind the guard                                                                                                                                                                                                                                                                     |
| `RECIPIENT_HASH_SECRET`                       | [Only on compromise](secret-rotation-rehearsal.md#recipient_hash_secret), reconciling `email_suppression` in the same session before import                                                                                                                                                                                                                                                               |
| `RESEND_API_KEY`                              | [Create, set, verify, then revoke](secret-rotation-rehearsal.md#resend_api_key); emergency revokes first                                                                                                                                                                                                                                                                                                  |
| `RESEND_WEBHOOK_SECRET`                       | [`rotate-signing-secret`, then import](secret-rotation-rehearsal.md#resend_webhook_secret); never delete and recreate the webhook                                                                                                                                                                                                                                                                         |
| `OPS_PROBE_TOKEN`                             | [One value to both destinations](secret-rotation-rehearsal.md#ops_probe_token): the web app and the production prober (ISSUE-1550)                                                                                                                                                                                                                                                                        |
| Database role passwords                       | `ALTER ROLE … PASSWORD` over SSH with a generated value, then re-import the URL on its one app; `daisy_migrator` only on the migrator                                                                                                                                                                                                                                                                     |
| `OPERATOR_API_KEYS` / admin key               | Add the new `kid` on web, switch the admin app's `OPERATOR_API_KEY_ID`/`OPERATOR_API_KEY`, then remove the old `kid`; emergency is removing the `kid` ([client identity, operator listener](deploy-staging.md#client-identity-on-fly-verify-on-every-deploy))                                                                                                                                             |
| `LIVEKIT_*`, `MEDIA_WORKER_SECRET`            | Generate once, stage on every app that holds it in one session (step 6), then `fly secrets deploy -a` each; applying a LiveKit secret restarts the node and ends its calls, so hold for live Rounds first                                                                                                                                                                                                 |
| `CLICKHOUSE_*_PASSWORD`                       | Never log-pipeline's step 2, which passes passwords as arguments: generate the new value as [step 12](#12-log-store-and-shipper-dec-252-dec-253) does, stage it by `fly secrets import --stage` on the store, the shipper (shipper password) and the admin app (reader password), then `fly secrets deploy -a` the store first, then the shipper and the admin app                                        |
| `NATS_TOKEN`                                  | Before its 90 days, after confirming `fly apps list -o daisy-debate-production` lists only production apps: `printf 'NATS_TOKEN=%s\n' "$(fly tokens create readonly -o "$ORG" -n log-shipper-production -x 2160h)" \| fly secrets import -a "$APP-log-shipper" >/dev/null`, then `fly tokens list` and `fly tokens revoke` the old one. Never log-pipeline's staging command, which names the staging org |
| `STRIPE_*`                                    | Roll the restricted key in Stripe, import the new key, verify a delivery, then expire the old key; roll the webhook secret in Stripe and import it                                                                                                                                                                                                                                                        |
| `OPENROUTER_API_KEY`, Sentry and PostHog keys | Create the replacement at the vendor, import it to every app holding it, verify, then revoke the old one                                                                                                                                                                                                                                                                                                  |
| `SENTRY_AUTH_TOKEN`                           | Create a new integration token, use it on the next build, revoke the old one                                                                                                                                                                                                                                                                                                                              |
| `ADMIN_ATTEMPT_KEY`                           | Generate a new value and import it on the admin app; it keys the admin sign-in rate-limit buckets (SHA3-256 of the address), so rotating it only resets those buckets                                                                                                                                                                                                                                     |

## Adding Watch (after WATCH-H)

Watch capture is off in production until WATCH-H records the owner's approval
of recording lawful basis, notices, participant rights, retention and
processor and storage obligations. Then, with a new 6PN decision admitting
the Watch apps: create the Egress, encoder, recorder and audience publisher
apps and the media Redis from their staging configs by the substitution
table; set the three Watch roles' passwords and their URLs; create the
Tigris buckets with `fly storage create` and their CORS rules; set LiveKit's
`REDIS_HOST`/`REDIS_PASSWORD`; and add `BROADCAST_CAPTURE`,
`RECORDING_CAPTURE` and `BROADCAST_PUBLIC_ORIGIN` to the production web
config in a reviewed change. Follow "Turning the pipeline on" in
[deploy-staging §11](deploy-staging.md#11-live-rounds-livekit-realtime-and-the-capture-worker-issue-528)
and [recordings](recordings.md). A Youth Round is viewed by Open's rules,
and its content leaves Daisy (download, Stream this Round and its official
feed) only while every youth debater holds an active media release: the
reuse fence of [ADR 0161](../decisions/0161-youth-rounds-follow-open-visibility.md)
§1 and §3.

## Go/no-go checklist

Every line needs its named person's recorded answer before members are let in.
A merged PR or a passing test never stands in for a sign-off.

| #   | Check                                                                                                                                                                                                                | Who                 | Record                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------------------------------- |
| 1   | DEC-513 confirmed: one production environment, invite gate, billing on                                                                                                                                               | Owner               | DEC-513                          |
| 2   | DEC-253 confirmed and the production organisation created by the owner                                                                                                                                               | Owner               | DEC-253, LAUNCH-10               |
| 3   | Production 6PN admission decision recorded and confirmed; DEC-524 (names) confirmed or the names changed                                                                                                             | Owner               | New DEC (step 2)                 |
| 4   | Every open decision needed before stand-up answered                                                                                                                                                                  | Owner               | ISSUE-1547 to ISSUE-1555         |
| 5   | Production configs PR merged with its verifiers                                                                                                                                                                      | Owner (deploy rail) | ISSUE-1556                       |
| 6   | **BILL-H**: live Stripe account, live keys and webhook, tax registration, counsel-reviewed Terms and refund policy, minors ruling                                                                                    | Owner               | BILL-H                           |
| 7   | **PRIV-H**: for Fly, Resend, OpenRouter, Sentry, PostHog (production project), Stripe, Tailscale and any Tigris use: organisation ownership, region, transfer safeguard, executed DPA, secrets in the platform store | Owner               | PRIV-H, compliance.md Processors |
| 8   | **Counsel**: privacy policy and Terms approved and served (WAIT-6.x, ISSUE-720, ISSUE-743, LAUNCH-6); every lawful basis and retention period (COMP-4); 13 to 15 accounts                                            | Counsel, owner      | LAUNCH-10, COMP-4                |
| 9   | **WATCH-H**: either signed for the concrete release, or Watch confirmed off in production (no capture lines in the web config)                                                                                       | Owner               | WATCH-H                          |
| 10  | **FOR-H.1**: the freestyle-only-ranked migration's owner sign-off for running it against this environment                                                                                                            | Owner               | FOR-H.1                          |
| 11  | Postgres backups running and a production-shaped restore rehearsed against the chosen RPO and RTO                                                                                                                    | Owner               | ISSUE-1549                       |
| 12  | Dedicated prober live at the chosen cadence, alerting Incidents                                                                                                                                                      | Owner               | ISSUE-1550                       |
| 13  | Load test passed at the recorded launch load (rooms, realtime, media)                                                                                                                                                | Owner               | ISSUE-1551                       |
| 14  | Step 14 all green on the candidate: `GIT_COMMIT` on every app built from `apps/web/Dockerfile`, and matching `*_SOURCE_COMMIT` on LiveKit and the log store                                                          | Operator (owner)    | Delivery post of the SHA         |
| 15  | First operator enrolled on a real device; admin unreachable off the tailnet                                                                                                                                          | Owner               | PRIV-H (Tailscale), step 15      |
| 16  | Attendance probe healthy (three consecutive healthy samples), or launch accepted without absence inference                                                                                                           | Owner               | ISSUE-1557                       |
| 17  | `flags.release_default` reads `catalogue`; `pricing-page` and `premium-checkout` opened only after rows 6 to 8                                                                                                       | Owner               | ISSUE-1555, LAUNCH-5             |
| 18  | `PREMIUM_BETA_GRANT` is `false`; `bot-debates` closed                                                                                                                                                                | Owner               | DEC-247, #921                    |
| 19  | Every production secret's owner, location and rotation date known; no production secret in GitHub, PageSpace or any agent's environment                                                                              | Owner               | This runbook                     |
| 20  | The database, web, realtime, media-worker and Redis failure drills run on staging and recorded against [their checklists](failure-drills.md)                                                                         | Owner               | LAUNCH-8.h1 to LAUNCH-8.h5       |

## Open decisions

Each is filed in Issues → Pending decisions (or Backlog for the work an answer
unblocks). Nothing in this runbook invents its value.

| Issue      | Decision                                                                                           | Needed before              |
| ---------- | -------------------------------------------------------------------------------------------------- | -------------------------- |
| ISSUE-1547 | Production region, and whether every app shares it                                                 | Stand-up                   |
| ISSUE-1548 | Machine counts and sizes per app, rolling web deploys, Redis plan and replicas, LiveKit node count | Stand-up                   |
| ISSUE-1549 | Postgres hosting, backup method and frequency, RPO and RTO                                         | Stand-up                   |
| ISSUE-1550 | The production prober's host and cadence, and where its token lives (ADR 0046)                     | Launch                     |
| ISSUE-1551 | Launch load: simultaneous Rounds, members in Rounds, spectators                                    | Launch (load test)         |
| ISSUE-1552 | Production public origin, realtime and LiveKit hostnames                                           | Stand-up (before passkeys) |
| ISSUE-1553 | Which vendors get a separate production account, project or key                                    | Stand-up                   |
| ISSUE-1554 | The production admin cluster and tailnet hostname                                                  | Stand-up                   |
| ISSUE-1555 | How the owner opens release flags in production                                                    | Launch                     |
| ISSUE-1556 | (Backlog) the production configs and verifiers PR                                                  | Stand-up                   |
| ISSUE-1557 | (Backlog) a production-guarded attendance probe fixture                                            | Launch                     |
