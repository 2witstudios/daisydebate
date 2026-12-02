# Deploy: Fly.io staging (AUTH-7.0)

Always-on staging deployment of `apps/web` on Fly.io, org `daisy-debate`
(owner decision DEC-40).
`fly.toml` (repo root) and `apps/web/Dockerfile` define the app, and
`fly.migrate.toml` the release-only migrator app beside it; this is the
operator runbook for the account-side steps a Builder agent cannot take
(creating billing-adjacent resources, setting secrets, deploying). Every
step's flag names were verified against the installed `flyctl` (v0.4.105,
`flyctl version`) and https://fly.io/docs/reference/configuration/ /
https://fly.io/docs/flyctl/ as of 2026-09-22 — re-check flag names if the
installed flyctl has since changed.

The app's public origin is `https://beta.daisydebate.com` (custom domain,
owner-set; certificate issued on the Fly app 2026-10-28). `PUBLIC_APP_URL`
names that origin: it is the trusted sign-in Origin, the passkey RP ID, the
realtime WebSocket origin gate (`REALTIME_ALLOWED_ORIGINS` falls back to it),
and the host email links use. The Fly hostname
`https://daisy-debate-staging.fly.dev` keeps serving the same app and stays
the Resend webhook target and the operator path. Postgres is an always-on
Fly machine in the same org and Redis is Fly-native Upstash (owner decision, September 22), both reached
through the `DATABASE_URL` / `MIGRATION_DATABASE_URL` / `REDIS_URL`
contract — no new client libraries.

For the temporary Daisy Tab parent deployment and hold of automatic main
deployments, follow [Daisy Tab staging handover](daisy-tab-staging.md).

## Image workspace inputs (ISSUE-405)

The web and release-only migrator share `apps/web/Dockerfile`. Both the
`deps` and `prod-deps` stages copy the web manifest and every package
manifest before `bun install --frozen-lockfile` (production-only in
`prod-deps`). The runtime image includes the packages' raw TypeScript
source, including ingress and media; installing their workspace symlinks
alone does not supply their exported modules. The same file builds the
realtime service and the capture worker as their own stages (`realtime`,
`media-worker`) over a shared `server-source` stage, so their images never
run the Next build; both install stages also copy their manifests
([live Rounds](#11-live-rounds-livekit-realtime-and-the-capture-worker-issue-528)).

`scripts/docker-workspaces.test.ts` discovers repository workspaces and
follows transitive workspace dependencies. The CI quick check and
`bun check` run it, rejecting missing manifests in either install stage
and missing runtime source. The required CI image job also builds the
complete shared runtime image and imports ingress and media with production
dependencies. Its negative controls remove each input,
move a manifest past installation, and add an unseen transitive workspace.
When adding a package or workspace dependency, update the image inputs in
the same change. Local image proof uses the repository root as context:

```sh
bun test scripts/docker-workspaces.test.ts
docker build --target deps -f apps/web/Dockerfile .
docker build --target prod-deps -f apps/web/Dockerfile .
docker build -f apps/web/Dockerfile -t daisy-web-image-proof .
```

These commands build local images without deploying. A green CI run proves
its checks; confirm the deploy job actually ran and the live image's
`GIT_COMMIT` matches the intended candidate before treating it as shipped.

## Database credentials (ISSUE-39, ISSUE-102)

Two Fly secrets hold two different PostgreSQL roles, in two different Fly
apps. Fly secrets are app-wide: every secret of an app is an environment
variable on every machine of that app, and on its `release_command`
machine too. Fly has no release-only or per-machine secret. A
`MIGRATION_DATABASE_URL` set on the web app would therefore sit in every
web machine's environment, not only the release command's. So the owner
credential lives in its own release-only app
([ADR 0041](../decisions/0041-migration-credential-in-a-release-only-app.md)):

| Secret                   | App                                                      | Role                                                                                    | Used by                                                                                                                                                                                               |
| ------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MIGRATION_DATABASE_URL` | `daisy-debate-staging-migrate` (`fly.migrate.toml`) only | `daisy_migrator`, the schema owner: no superuser, `CREATEROLE` or `CREATEDB` (ADR 0080) | That app's `release_command` (`packages/db/scripts/migrate.ts`), on a temporary machine destroyed when it exits. The runner refuses to run in production without this secret                          |
| `DATABASE_URL`           | `daisy-debate-staging` (`fly.toml`)                      | `daisy_web`, DML only (created by the operator, ADR 0080)                               | The web app. `start.ts` refuses to start if this role can create or alter anything in schema `public`, and production config refuses to start with `MIGRATION_DATABASE_URL` in the environment at all |

The migrator app has no services and no machines. The workflow deploys it
with `--update-only`, so the only machine that ever holds the owner
credential is the release command's temporary one.

The operator creates every runtime role (`daisy_web`, `daisy_realtime`,
`daisy_media_worker`) and grants it `CONNECT` before the first deploy (step
2), because the migration owner cannot create roles (ADR 0080). The
baseline's guarded `CREATE ROLE` then skips them and grants their table
privileges.

## Cost (per the owner's spend constraint)

Owner decision DEC-40 (confirmed 2026-09-29): the staging web app is always
on. `fly.toml` sets `min_machines_running = 1` and
`auto_stop_machines = "off"`, so its one machine runs continuously and is
billed for every second. Prices were re-read from Fly's live pricing page
on 2026-09-29: shared CPU $0.00000075 per vCPU-second, with 256MB included
per shared vCPU, plus $0.00000193 per GB-second of additional RAM,
multiplied by the region's markup. Chicago (`ord`) carries a 1.25 markup.
A month is 30 days (2,592,000 s), as Fly's own calculator counts it.

| Piece                                                                                                                      | Monthly cost                                                                                                                                                              | Source                             |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Web machine `daisy-debate-staging` (shared-cpu-1x, 512mb, `ord`), always on (resized for ISSUE-528, below)                 | (0.00000075 + 0.25 × 0.00000193) × 1.25 ≈ $0.00000154/s ≈ **$3.99/month** (about $4). A running machine's rootfs is not billed separately                                 | https://docs.fly.io/about/pricing/ |
| Migrator app `daisy-debate-staging-migrate`                                                                                | $0: it has no machines; the release command's temporary machine bills only for the seconds each migration runs                                                            | https://docs.fly.io/about/pricing/ |
| Fly Postgres machine `daisy-debate-staging-db` (shared-cpu-1x 256MB, 1GB volume), always on (resized for ISSUE-528, below) | 0.00000075 × 1.25 × 2,592,000 ≈ $2.43/month compute + $0.15/month volume. Owner decision: left running; `fly machine stop` between sessions drops it to the volume charge | https://docs.fly.io/about/pricing/ |
| Fly Redis `daisy-debate-staging-redis` (Upstash, Pay-as-you-go)                                                            | $0 at rest; $0.20 per 100K commands                                                                                                                                       |                                    |
| Resend                                                                                                                     | Free tier covers low-volume staging email and webhooks; no cost beyond the account itself                                                                                 | https://resend.com/pricing         |

Live Rounds (ISSUE-528, DEC-228) resized and added machines, each always on, by
the same formula (a shared vCPU includes 256MB):

| Machine                                            | Size                 | Monthly                     |
| -------------------------------------------------- | -------------------- | --------------------------- |
| Web `daisy-debate-staging`                         | shared-cpu-4x, 1gb   | ≈ $9.72 (was $3.99)         |
| Postgres `daisy-debate-staging-db`                 | performance-2x, 4gb  | ≈ $80 (was $2.43)           |
| LiveKit `daisy-debate-staging-livekit`             | shared-cpu-1x, 512mb | ≈ $3.99 + $2 dedicated IPv4 |
| Realtime `daisy-debate-staging-realtime`           | shared-cpu-1x, 512mb | ≈ $3.99                     |
| Capture worker `daisy-debate-staging-media-worker` | shared-cpu-1x, 1gb   | ≈ $7.12                     |

Measured on 2026-10-24: with the Round workers running, the web machine at
shared-cpu-1x showed 70% CPU steal and stalled database round trips to 70 ms,
past the 3 s transaction budget; at shared-cpu-4x it showed 0%. Three more
services' pools and their per-second loops left the 256MB Postgres machine
at 93% CPU pressure with 23MB free. At shared-cpu-2x 1gb it measured 1.5%
at first, then 51% CPU steal once its burst ran out while using 4% CPU:
host contention, which stretched each media admission to 9 to 34 s. A
dedicated vCPU (performance-1x, Fly's list price $32.19 with the ord markup)
measured 0% steal and 40 to 130 ms per media store call. In all about
$67/month at rest, about $60 more than before; Postgres is most of it, and
it is the one machine shared CPU cannot serve.

Read from Fly on 2026-11-04 (staging only, read-only): Postgres
`daisy-debate-staging-db` is performance-2x with 4 GB and `max_connections` 300; web
`daisy-debate-staging` is 1 machine, shared-cpu-4x with 1 GB. One web process holds at
most 34 connections (`WORKLOAD_PROFILES.web`). That is per process, the sum grows with
web machines, and production's topology is undecided, so this is no production limit.

Measured on 2026-10-28 (ISSUE-809): at performance-1x every database round
trip, from the web and realtime machines alike, stalled 2.5 to 4 s about 40
times a day, even at one request per second. Each stall outlasted the 3 s
transaction budget, so every open writer aborted and closed its own
connection (Postgres logs "unexpected EOF on client connection with an open
transaction"), and the one vCPU failed Fly's CPU-pressure health check. The
machine is now performance-2x, 4gb, and every app dials Postgres directly
over 6PN (`daisy-debate-staging-db.internal:5432`, the machine's HAProxy),
not through Fly Proxy (`.flycast`), so no shared proxy hop sits in the
transaction path. Media egress
beyond Fly's free allowance bills per GB.

Before ISSUE-528: about $6.57/month at rest: the always-on web machine ($3.99), the
always-on Postgres machine ($2.43) and its volume ($0.15). Staging traffic
adds Redis commands and outbound data transfer on top. The AUTH-7.7 alert
probe (`auth-alerts.yml`) adds nothing: it requests a machine that is
already running.

## Security proof against the live app (AUTH-7.8)

`bun scripts/staging-security-probe.ts [--url https://beta.daisydebate.com]
[--app daisy-debate-staging]` proves,
with non-mutating GET/POST-with-bad-origin requests only, that the deployed
app redirects plaintext HTTP to HTTPS, sets no credentialed wildcard CORS,
never shares-caches an account response, refuses a cross-origin state
change (including the `Origin: null` scope, AUTH-4.6) and resolves one real
client identity regardless of a forged `X-Forwarded-For` or `Fly-Client-IP`.
The trusted-client-IP and secret-leak checks additionally read `fly logs`
when this machine has an authenticated flyctl session (`NOT RUN` otherwise).
It never signs in — a real Set-Cookie attribute check needs an actual
session, which is the owner's "Checklist — AUTH-6.6 real-device passkey
evidence" step; the local proof is
`apps/web/e2e/auth-routes.e2e.ts`'s "a real sign-in sets a host-only,
HttpOnly, Secure, SameSite session cookie" test, over the production
server's HTTPS front.

## Client identity on Fly (verify on every deploy)

`apps/web/src/server/ingress.ts` stamps `x-daisy-client-ip` from the raw
socket peer unless that peer is a configured trusted proxy (zero trust: a
forwarded header is only ever read from a peer the deployment names as its
own proxy). Fly's edge (fly-proxy) terminates the client's TLS connection
and reaches the machine over its private IPv4 link — "Fly Proxy reaches
services through a private IPv4 address on each VM, so the process should
listen on `0.0.0.0:<port>`" (https://fly.io/docs/networking/app-services/),
which `apps/web/src/server/start.ts` does. The socket peer is therefore
fly-proxy, not the caller. Once that peer is trusted, `client-ip.ts`
(`resolveClientIp`, AUTH-7.9) reads Fly's own resolved `Fly-Client-IP`
(https://fly.io/docs/networking/request-headers/), falling back to walking
`X-Forwarded-For` from the right only when it is absent or unusable.

**Measured, not inferred (ISSUE-162, 2026-09-28, machine `811006b93572d8`):**
reading `/proc/net/tcp` and `/proc/net/tcp6` over `fly ssh console` during
about 40 seconds of public requests showed the app listening on IPv4
`0.0.0.0:8080` only, and every public connection arriving from
`172.19.3.97` — the machine's default gateway (the host end of its
`172.19.3.96/29` link; the machine is `.98`). None arrived over 6PN
(`fdaa::/8`), which the app does not listen on for this port. Two short
connections came from `172.16.3.98`, not the gateway; they are untrusted
and resolve to themselves. Their source is unverified: they are most likely
Fly's own `http_service.checks` against `/api/health/*` (every 15 s), which
would make them harmless, but that is inferred, not measured. If they are
sign-in traffic, those callers share one rate-limit identity. The
post-merge "Client identity on Fly" check records the answer on ISSUE-162.

**Behind the gate (ADR 0116).** The web gate now holds the port fly-proxy reaches, and web
listens on loopback with `AUTH_TRUSTED_PROXIES = "127.0.0.1"`. The boundary below is the gate's:
`apps/web/gate/start.sh` reads `/proc/net/route` and trusts `Fly-Client-IP` only from the default
gateway. It overwrites the header for any other peer. The `gateway` keyword remains for a process
facing fly-proxy directly. Measure the peer on the gate's port when repeating the check.

**Trust boundary (DEC-39, owner decision 2026-09-28, supersedes DEC-36):
only this machine's default gateway may supply a client IP.** `fly.toml`
sets `AUTH_TRUSTED_PROXIES = "gateway"`. At start, `start.ts` reads
`/proc/net/route` once and `createProductionServer`
(`apps/web/src/server/server-wiring.ts`, through `trusted-proxies.ts`'s
`defaultGateway` and `resolveTrustedProxies`) replaces the keyword with that
single address — derived per machine, so it follows a machine moved to
another host without a config change. No range is trusted: not `fdaa::/8`
(every machine and WireGuard/`fly ssh` peer in the organization shares it),
not the rest of `172.16.0.0/12`, and not Fly's public edge
(`66.241.124.0/22`), which is never the socket peer. When the table has no
default gateway, or more than one, nothing is trusted for the keyword and
the server logs `ingress.trusted_proxy.unresolved` (warn) at start. That
fails closed: every caller then shares the gateway's identity, so
client-keyed rate limits become one staging-wide bucket (the magic-link
rule, `MAGIC_LINK_CLIENT_RULE` in `apps/web/src/features/auth/abuse/rate-limit.ts`,
becomes 3 requests per 60 seconds for everyone). Treat that event as an
incident, not noise.

**Who can reach this machine without fly-proxy.** The public internet
cannot reach 6PN, but that is not the boundary. Fly's private networking
docs (https://fly.io/docs/networking/private-networking/, re-read
2026-09-29) state that "Fly Apps in an organization are connected by a
mesh of WireGuard tunnels using IPv6 called a 6PN" and that "6PN addresses
directly connect one Fly Machine with another, bypassing the Fly Proxy".
So any machine of any app in the `daisy-debate` org, and any WireGuard
peer (`fly ssh`, `fly proxy`, `fly wireguard`), can open a connection to
this machine's 6PN address that fly-proxy never sees, and can send any
`Fly-Client-IP` or `X-Forwarded-For` it likes. The trust boundary is
therefore the one address `AUTH_TRUSTED_PROXIES = "gateway"` resolves to:
`resolveClientIp` (`apps/web/src/server/client-ip.ts`) reads a
forwarded header only from that peer. A connection that arrives over 6PN
has its own `fdaa:` address as its socket peer, which is not trusted, so it
is keyed by that address and its headers are ignored.
**Measured (2026-09-29, from `daisy-debate-staging-db`'s machine over
`fly ssh console`):** this machine's 6PN address answered a TCP connection
on port 22 (hallpass SSH) in 2 ms, so the org's other machines do reach it
directly. Port 8080 on the same address refused the connection: the app
listens on IPv4 `0.0.0.0:8080` only (`/proc/net/tcp`), and nothing but SSH
listens on 6PN (`/proc/net/tcp6`). A request carrying a forged
`Fly-Client-IP` therefore never reached the app over 6PN. If the app ever
listens on IPv6 too, such a request is still keyed by its own `fdaa:` peer,
not by the header.

**The operator listener (ADR 0079).** Once the `OPERATOR_API_KEYS`
secret is set, this machine also listens on its own 6PN address
(`fly-local-6pn`, resolved at start and refused unless it is in
`fdaa::/16`), port 8081, for the signed operator API only. It is not in
`[[services]]`, so fly-proxy never routes to it and it has no public
address; any org machine or WireGuard peer can reach it, so it treats
network position as reachability only. Every request must carry a valid
`DAISY-OPERATOR-V1` signature for the configured audience, an unused nonce
(Redis `SET NX`, refused while Redis is down) and a capability the
admin service holds; forwarded headers are never read. Without the
secret the listener does not start (`operator.listener.disabled`). Key
rotation: add the new `kid` to `OPERATOR_API_KEYS`, switch the admin
app's `OPERATOR_API_KEY_ID`/`OPERATOR_API_KEY`, then remove the old
`kid`; emergency revocation is removing the `kid` (the secret change
restarts the app). This listener and the admin apps joining the 6PN need
the BETA-H owner sign-off below.

**Pre-condition: owner sign-off before another app joins the org.** Every
app created in the `daisy-debate` org puts its machines on this 6PN. While
this trust configuration stands, no app beyond the three this runbook
creates (`daisy-debate-staging`, `daisy-debate-staging-migrate` and
`daisy-debate-staging-db`) may be created in the org until the owner has
signed off explicitly and that sign-off is recorded: a decision recorded
with `bun decision:record`, confirmed by the owner, and linked from this
section. Recorded sign-offs: DEC-229 (2026-10-24, ISSUE-528) admits
`daisy-debate-staging-realtime` and `daisy-debate-staging-media-worker` to
this 6PN; DEC-230 revises it to admit `daisy-debate-staging-livekit` too,
because native clients inside Fly reach its media only over 6PN; DEC-354 (2026-11-03, SFU-5; the owner's sign-off on a second node, relayed by the point guard, pending confirmation on the record) admits `daisy-debate-staging-livekit-b`; DEC-250
(2026-10-27, BETA-H; recorded on the owner's behalf under the orchestrator's
autonomy rule and pending the owner's confirmation) admits `daisy-debate-staging-admin` and
`daisy-debate-staging-admin-migrate` and the web app's operator listener on
its 6PN address `:8081` (section 12). This is a security-behavior change, so it is the owner's call, not
a Builder's or an operator's. The sign-off must say whether the new app's
machines may reach this one over 6PN, or whether it goes in a custom
private network (`fly apps create --network`) instead.

Confirm the resolved identity after each deploy by comparing, never by
recomputing: the log line's `clientIdHash` is keyed by a subkey of
`BETTER_AUTH_SECRET` (`apps/web/src/server/client-ip.ts`), so it
cannot be reproduced from an address, and the raw address is never
logged (ADR 0019's loggable fields).

```
# /api/health/ready (not /live, which logs nothing) routes through
# handleOperation, whose http.request.completed log carries clientIdHash.
# Send one request from this machine and one from a different network
# (a phone hotspot, a cloud shell):
curl -s https://<app>.fly.dev/api/health/ready
fly logs -a <app> --no-tail | grep '"event":"http.request.completed"'
```

Two callers on different networks must produce two different
`clientIdHash` values, and repeat requests from one caller the same value.
If every request carries the same hash, whichever network it came from,
the ingress is resolving fly-proxy's own address rather than the caller.

Then prove a caller cannot choose its own identity. From one machine, send
two requests with different forged `X-Forwarded-For` values, and two more
with different forged `Fly-Client-IP` values:

```
curl -s https://<app>.fly.dev/api/health/ready -H "X-Forwarded-For: 203.0.113.9"
curl -s https://<app>.fly.dev/api/health/ready -H "X-Forwarded-For: 198.51.100.7"
curl -s https://<app>.fly.dev/api/health/ready -H "Fly-Client-IP: 203.0.113.9"
curl -s https://<app>.fly.dev/api/health/ready -H "Fly-Client-IP: 198.51.100.7"
fly logs -a <app> --no-tail | grep '"event":"http.request.completed"'
```

All four lines must carry the same `clientIdHash`, which is also the value
this machine logs with no forged header at all: fly-proxy overwrites both
headers with its own resolved value before the app ever sees the request,
so a caller-supplied `Fly-Client-IP` or `X-Forwarded-For` never reaches
`client-ip.ts`. A different hash on any of the four means the ingress
trusted a caller-supplied hop, so a caller could pick its rate-limit
identity.

If every caller resolves to one hash, first check the start-up log for
`ingress.trusted_proxy.unresolved`, then re-measure the peer address as
above before changing `AUTH_TRUSTED_PROXIES`; never widen it to a range to
make the symptom go away.

Better Auth trusts only `x-daisy-client-ip` (`CLIENT_IP_HEADER`), stamped by
the ingress above — there is no deployment-configurable header list to set
here.

## Always-on behavior (DEC-40)

- **The machine keeps running.** `auto_stop_machines = "off"` means
  fly-proxy never stops it for idleness, and `min_machines_running = 1`
  keeps one machine in the region. It stops only for a deploy, a
  `fly machine restart`, a host event or a crash. `auto_start_machines =
true` starts it again on the next request if it is ever found stopped.
  Check it at any time with `fly status -a daisy-debate-staging`: the one
  `app` machine is `started`, with 2 of 2 checks passing.
- **The hourly retention sweep runs continuously.**
  `apps/web/src/server/start.ts` starts the retention sweep (hourly
  `setInterval`, `runOnStart: true`) in-process, so expired verification,
  session, outbox and email rows and lapsed online-presence members are
  pruned every hour, and once more right after every deploy or restart.
- **Start-up and health checks (ISSUE-172).** `start.ts` opens port 8080
  before its slow start-up work (the runtime-role check and Next's
  `prepare()`), behind `createStartupGate`
  (`apps/web/src/server/listen-first.ts`). Until that work finishes,
  `/api/health/live` answers `200` and every other path, `/api/health/ready`
  included, answers `503` without reaching Next, so fly-proxy routes no
  traffic to a machine that is still preparing. The process then logs
  `server.ready` with `durationMs`, the time from listening to ready.
  **Measured on Fly (ISSUE-172, ISSUE-194, 2026-09-29, machine
  `811006b93572d8`):** 13 boots, 9 by `fly machine stop` then
  `fly machine start` and 4 by `fly deploy` (the last, boot 13, is the
  deploy that applied the 15s grace period). Every offset is from the
  boot's anchor, its first platform log line ("Starting machine", or
  "Configuring firecracker" for a deploy), to the `server.start` and
  `server.ready` log lines' `time` and Fly's "Health check ... is now
  passing" lines, all read from `fly logs -a daisy-debate-staging -j`.

  | #   | Kind       | Anchor (UTC)             | server.start | server.ready | Liveness passing | Readiness passing | server.ready durationMs |
  | --- | ---------- | ------------------------ | ------------ | ------------ | ---------------- | ----------------- | ----------------------- |
  | 1   | stop/start | 2026-09-29T16:33:59.724Z | 3.43s        | 6.11s        | 3.53s            | 7.76s             | 2680                    |
  | 2   | stop/start | 2026-09-29T16:34:33.950Z | 3.38s        | 6.03s        | 4.91s            | 7.92s             | 2655                    |
  | 3   | stop/start | 2026-09-29T16:35:04.945Z | 3.43s        | 6.08s        | 3.48s            | 7.70s             | 2655                    |
  | 4   | stop/start | 2026-09-29T16:36:24.862Z | 3.56s        | 6.15s        | 3.79s            | 8.01s             | 2594                    |
  | 5   | stop/start | 2026-09-29T16:36:59.131Z | 3.42s        | 6.10s        | 3.91s            | 7.53s             | 2672                    |
  | 6   | stop/start | 2026-09-29T16:37:32.408Z | 3.41s        | 6.08s        | 3.82s            | 7.43s             | 2663                    |
  | 7   | stop/start | 2026-09-29T16:38:06.554Z | 3.44s        | 6.09s        | 4.06s            | 7.68s             | 2648                    |
  | 8   | stop/start | 2026-09-29T16:38:38.477Z | 3.40s        | 6.06s        | 4.71s            | 7.74s             | 2660                    |
  | 9   | stop/start | 2026-09-29T16:39:42.763Z | 3.47s        | 6.03s        | 5.00s            | 7.41s             | 2561                    |
  | 10  | deploy     | 2026-09-29T16:41:53.141Z | 5.01s        | 7.62s        | 5.59s            | 9.21s             | 2615                    |
  | 11  | deploy     | 2026-09-29T16:42:42.490Z | 4.43s        | 7.08s        | 4.49s            | 8.72s             | 2646                    |
  | 12  | deploy     | 2026-09-29T16:43:31.306Z | 4.39s        | 7.08s        | 5.14s            | 8.76s             | 2695                    |
  | 13  | deploy     | 2026-09-29T16:45:20.625Z | 4.98s        | 7.66s        | 6.27s            | 9.28s             | 2687                    |

  | Phase                                       | min   | median | max   | p95 (nearest rank) |
  | ------------------------------------------- | ----- | ------ | ----- | ------------------ |
  | Port open (`server.start`)                  | 3.38s | 3.44s  | 5.01s | 5.01s              |
  | Start-up work (`server.ready` `durationMs`) | 2.56s | 2.66s  | 2.70s | 2.70s              |
  | `server.ready`                              | 6.03s | 6.10s  | 7.66s | 7.66s              |
  | Liveness check passing (`servicecheck-00`)  | 3.48s | 4.49s  | 6.27s | 6.27s              |
  | Readiness check passing (`servicecheck-01`) | 7.41s | 7.76s  | 9.28s | 9.28s              |

  Nearest-rank p95 of 13 is the 13th smallest value (⌈0.95 × 13⌉ = 13).
  Readiness passing, sorted: 7.41, 7.43, 7.53, 7.68, 7.70, 7.74, 7.76,
  7.92, 8.01, 8.72, 8.76, 9.21, 9.28 s, so p95 is 9.28s. Under a 10s grace
  period that leaves 0.72s, less than the 2s margin this deployment
  requires, so `fly.toml` sets the readiness check's `grace_period` to
  15s: a 5.72s margin. (The first 12 boots alone give p95 9.21s, rank 12
  of 12, and a 5.79s margin.) Liveness passes by 6.27s at p95 and keeps
  10s (3.73s margin). The deploys are the slow end: the new VM boots while
  the old process drains. Re-measure after any change to start-up work:
  stream `fly logs -a daisy-debate-staging -j` to a file, run
  `fly machine stop <id>`, `fly machine wait <id> --state stopped` and
  `fly machine start <id>` several times, and read the "Starting machine",
  `server.start`, `server.ready` and "Health check ... is now passing"
  lines.

- **Resend webhook delivery.** Resend's webhooks are Svix-powered and retry
  non-2xx or unreachable deliveries 5 seconds, 5 minutes, 30 minutes, 2
  hours, 5 hours and 10 hours after the original attempt
  (https://resend.com/docs/dashboard/webhooks/introduction), roughly an
  18-hour window. A delivery normally reaches the running machine on its
  first attempt; one that lands during a deploy or restart gets `503` from
  the start-up gate and is retried inside that window.
- **Passkey RP hostname stability.** `apps/web/src/features/auth/server.ts`
  derives the WebAuthn RP ID as `new URL(config.PUBLIC_APP_URL).hostname`.
  `PUBLIC_APP_URL` is `https://beta.daisydebate.com`, and that hostname
  never changes across deploys or restarts; only the underlying machine and
  its 6PN address can change, and RP ID depends on neither. Passkeys
  registered against the public origin stay valid. Passkeys registered
  before the domain flip are bound to the fly.dev RP ID and stop working on
  the public origin; re-enroll them.

## 1. Create the app

```
fly auth login                       # once per operator machine
fly apps create daisy-debate-staging --org daisy-debate
fly apps create daisy-debate-staging-migrate --org daisy-debate   # release-only migrator (ADR 0041)
```

Verify: `fly status -a daisy-debate-staging` and
`fly status -a daisy-debate-staging-migrate` show both apps with no machines
yet (this only reserves the names; the `app` fields of `fly.toml` and
`fly.migrate.toml` must match).

These two apps and step 2's Postgres app are the only apps this org may
hold without the owner's recorded sign-off; see "Pre-condition: owner
sign-off before another app joins the org" under "Client identity on Fly".

## 2. Provision Postgres

Owner decision (September 22): staging Postgres is an ordinary Fly machine
in the same org, left running (about $2.43/month for shared-cpu-1x 256MB in
`ord` plus $0.15/GB volume, see "Cost"), not an external provider. It is a single unmanaged
machine: no automatic backups or failover — fine for staging only.

```
fly postgres create --name daisy-debate-staging-db --org daisy-debate --region ord \
  --vm-size shared-cpu-1x --volume-size 1 --initial-cluster-size 1
# The migration owner, attached to the migrator app only. Attach creates a
# superuser login, prints its URL and sets it as that app's secret. Reduce it
# at once to the least-privilege owner (ADR 0080): it keeps the database and
# everything it migrates, and loses every cluster privilege. Create the
# runtime roles below before the first migration, because it cannot.
fly postgres attach daisy-debate-staging-db -a daisy-debate-staging-migrate \
  --database-name daisy_debate_staging --database-user daisy_migrator \
  --variable-name MIGRATION_DATABASE_URL
echo "ALTER ROLE daisy_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;" \
  | fly ssh console -a daisy-debate-staging-db \
      -C 'sh -c "psql -X -q -v ON_ERROR_STOP=1 postgres://postgres:\$OPERATOR_PASSWORD@localhost:5433/postgres"'

# The runtime roles, once, before the first deploy: daisy_web with a random
# password, and daisy_realtime and daisy_media_worker without one (section 11
# sets theirs). The database grants PUBLIC no CONNECT, so each role gets it
# here. Run over SSH: `fly postgres connect` needs a terminal and hangs on
# piped input.
DAISY_WEB_PASSWORD="$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))')"
printf "CREATE ROLE daisy_web LOGIN PASSWORD '%s';\nCREATE ROLE daisy_realtime LOGIN;\nCREATE ROLE daisy_media_worker LOGIN;\nGRANT CONNECT ON DATABASE daisy_debate_staging TO daisy_web, daisy_realtime, daisy_media_worker;\n" "$DAISY_WEB_PASSWORD" \
  | fly ssh console -a daisy-debate-staging-db \
      -C 'sh -c "psql -X -q -v ON_ERROR_STOP=1 postgres://postgres:\$OPERATOR_PASSWORD@localhost:5433/daisy_debate_staging"' >/dev/null 2>&1 \
  && echo created
# Same host, port, database and query string as the URL attach printed;
# only the user and password differ.
fly secrets import -a daisy-debate-staging --stage <<SECRETS
DATABASE_URL=postgres://daisy_web:$DAISY_WEB_PASSWORD@<host:port from attach>/daisy_debate_staging?sslmode=disable
SECRETS
unset DAISY_WEB_PASSWORD
```

If a role already exists, rotate its password with `ALTER ROLE ...
PASSWORD '...'` instead of `CREATE ROLE`.

Verify: `fly secrets list -a daisy-debate-staging-migrate` shows only
`MIGRATION_DATABASE_URL`, and `fly secrets list -a daisy-debate-staging`
shows `DATABASE_URL` and no `MIGRATION_DATABASE_URL`.

## 3. Provision Redis

Upstash is native on Fly; the pay-as-you-go plan is free at staging volumes
($0.20 per 100K commands). The ProdPack prompt must be declined explicitly
when flyctl runs without a TTY:

```
fly redis create --org daisy-debate --region ord --name daisy-debate-staging-redis \
  --no-replicas --disable-eviction --plan "Pay-as-you-go" --enable-prodpack=false
fly redis status daisy-debate-staging-redis      # shows the private redis:// URL
fly secrets import -a daisy-debate-staging --stage <<SECRETS
REDIS_URL=<that url>
SECRETS
```

Verify: `fly secrets list -a daisy-debate-staging` shows `REDIS_URL` (staged).

## 4. Create the Resend webhook (before first deploy)

Before setting `EMAIL_FROM` (step 5), choose a sending path:

- **Normal staging delivery**: add and verify a sending domain in the Resend
  dashboard, then use a sender address from that domain (for example
  `Daisy <no-reply@yourdomain.example>`). Once verified, that domain can send
  to any recipient.
- **Account-only smoke test**: use the built-in `onboarding@resend.dev`
  sender with no domain setup. Resend restricts this sender to delivering
  only to the email address registered on the Resend account
  (https://resend.com/docs/knowledge-base/403-error-resend-dev-domain) — any
  other recipient gets a 403. Step 7's sign-in check must target that same
  account email when this path is chosen.

The signing secret only exists once the webhook is created, and production
refuses to boot without `RESEND_WEBHOOK_SECRET` — create the webhook first,
even though the app is not live yet; Resend will queue/retry failed
deliveries per the schedule above once the app exists.

1. In the Resend dashboard, create a webhook targeting
   `https://daisy-debate-staging.fly.dev/api/webhooks/resend` (the Fly
   hostname; the custom origin serves the same endpoint and the webhook is
   signature-verified, so it does not depend on `PUBLIC_APP_URL`).
2. Subscribe to: `email.sent`, `delivery_delayed`, `delivered`, `failed`,
   `bounced`, `complained`.
3. Copy the signing secret (`whsec_...`).

Verify: the Resend dashboard shows the webhook as created with those six
events checked (delivery will show as failing until step 7 — that's
expected, nothing is listening yet).

## 5. Set secrets

Rotating one of these later (routine or emergency) follows
[secret-rotation-rehearsal.md](secret-rotation-rehearsal.md) (AUTH-7.6),
including the safe `fly secrets import` pattern that never takes a secret
value as a CLI argument, and, for `OPS_PROBE_TOKEN`, the matching GitHub
repository secret it must always agree with.

`OPS_PROBE_TOKEN` also needs setting as a GitHub repository secret for the
scheduled `auth-alerts.yml` workflow (below), so it is generated into a
shell variable first, imported to Fly, then piped to `gh` from that same
variable — never displayed, never a command-line argument, never typed
twice:

```
# DATABASE_URL was set in step 2 and REDIS_URL staged in step 3; do not set
# them again here. MIGRATION_DATABASE_URL belongs to the migrator app only.
better_auth_secret="$(bun -e 'console.log(crypto.getRandomValues(new Uint8Array(32)).reduce((s,b)=>s+b.toString(16).padStart(2,"0"),""))')"
recipient_hash_secret="$(bun -e 'console.log(crypto.getRandomValues(new Uint8Array(32)).reduce((s,b)=>s+b.toString(16).padStart(2,"0"),""))')"
ops_probe_token="$(bun -e 'console.log(crypto.getRandomValues(new Uint8Array(32)).reduce((s,b)=>s+b.toString(16).padStart(2,"0"),""))')"
fly secrets import -a daisy-debate-staging --stage <<SECRETS
BETTER_AUTH_SECRET=$better_auth_secret
RECIPIENT_HASH_SECRET=$recipient_hash_secret
RESEND_API_KEY=re_...
EMAIL_FROM=Daisy <no-reply@yourdomain.example>
RESEND_WEBHOOK_SECRET=whsec_...
OPS_PROBE_TOKEN=$ops_probe_token
SECRETS
echo -n "$ops_probe_token" | gh secret set OPS_PROBE_TOKEN
unset better_auth_secret recipient_hash_secret ops_probe_token
```

`RECIPIENT_HASH_SECRET` is a distinct value from `BETTER_AUTH_SECRET`
(ADR 0044, ISSUE-141), never the same value copied twice: it keys the
suppression ledger and per-recipient rate-limit buckets independently of
the session-signing secret, so routinely rotating `BETTER_AUTH_SECRET`
never desynchronizes them.

`APP_VERSION` and `GIT_COMMIT` are non-secret and set per-release, not as
persistent secrets — pass them as build args or set them via
`fly deploy --env` at deploy time (step 6); production refuses to boot with
`APP_VERSION`/`GIT_COMMIT` at their `development`/`unknown` defaults
(`packages/config/src/index.ts`).

Verify: `fly secrets list -a daisy-debate-staging` shows all eight names
(not values — Fly never displays a set secret's value back), and no
`MIGRATION_DATABASE_URL`; `gh secret list` shows `OPS_PROBE_TOKEN` with a
recent "Updated" timestamp. Rotating `OPS_PROBE_TOKEN` later — planned or
emergency — is documented in
[secret-rotation-rehearsal.md](secret-rotation-rehearsal.md#ops_probe_token),
never repeated here.

Verify: the next scheduled (or manually dispatched) `auth-alerts.yml` run
succeeds against `/api/ops/alerts` — a stale GitHub-side value fails that
step with 401, distinguishing "both rotated" from "only Fly rotated."

## 6. First deploy

Run from the repository root (so `apps/web/Dockerfile`'s build context is
the monorepo), with a local Docker daemon: like the workflow (§10), both
commands build on this machine (`--local-only`), since Fly's 4-CPU Depot
builder stalls `next build` (ISSUE-542):

```
# 1. Migrate: the migrator app's release command, no machines created.
fly deploy -c fly.migrate.toml --local-only --update-only \
  --build-arg APP_VERSION="$(git rev-parse --short HEAD)" \
  --build-arg GIT_COMMIT="$(git rev-parse HEAD)"
# 2. Only after step 1 succeeds: the web app.
fly deploy -a daisy-debate-staging --local-only --ha=false \
  --build-arg APP_VERSION="$(git rev-parse --short HEAD)" \
  --build-arg GIT_COMMIT="$(git rev-parse HEAD)"
```

`fly.migrate.toml`'s `[deploy] release_command = "bun /app/packages/db/scripts/migrate.ts"`
runs once as `MIGRATION_DATABASE_URL`, before the web release. Its session
gives up on a lock after 1 s (ISSUE-112), so a migration blocked by live
traffic fails step 1 and step 2 never runs. Do not add a migration step
anywhere else. `fly.toml`'s own `release_command` is the web app's
configuration check, never a migration ([ADR 0940](../decisions/0940-release-checks-configuration-before-rollout.md),
[changing configuration](#changing-configuration)). The web app
starts as `DATABASE_URL` (`daisy_web`). A release still pointing
`DATABASE_URL` at the owner fails startup with "Production refuses a
DATABASE_URL role that …". A web app that still holds
`MIGRATION_DATABASE_URL` fails its release check before any machine
changes, naming `MIGRATION_DATABASE_URL` as malformed.

Verify: `fly releases -a daisy-debate-staging-migrate` shows the release as
successful and `fly machines list -a daisy-debate-staging-migrate` lists no
machines. `fly status -a daisy-debate-staging` shows one deployed release
and `fly releases -a daisy-debate-staging` shows it as successful.

`--ha=false` keeps one machine: without it `fly deploy` creates two for
high availability, which doubles the (idle-free) footprint and is
pointless for staging. If two exist, `fly scale count 1 -a daisy-debate-staging`.

## Changing configuration

Every app built from `apps/web/Dockerfile` (web, realtime, the media,
broadcast and recording workers, the audience publisher, the log shipper and
the admin app) runs its configuration check as its `release_command`
([ADR 0940](../decisions/0940-release-checks-configuration-before-rollout.md),
ISSUE-620). Before Fly updates any machine, a temporary machine from the new
image parses the app's secrets and `[env]` with every configuration reader
the process runs. If it refuses, the deploy step fails and every machine
stays on the release it was running. The step's log names the app, the
reader and the keys, never a value:

```
web configuration refused, so this release rolls out nowhere:
  server: malformed ROOM_POLICY.maxOpenRooms
  mail: missing RESEND_WEBHOOK_SECRET
```

A PR that changes a configuration schema names, in its Operational impact,
every secret the deploy needs added, changed or removed. Before that PR's
deploy, stage the change on each app it names. Staging restarts nothing, but a
machine that starts before the deploy reads the staged values, so stage just
before merging:

```sh
# New or changed value, generated in the shell, never typed or printed.
printf 'ROOM_POLICY=%s\n' "$NEW_ROOM_POLICY" \
  | fly secrets import -a daisy-debate-staging --stage
# A key the new schema refuses.
fly secrets unset -a daisy-debate-staging --stage OLD_KEY
fly secrets list -a daisy-debate-staging   # names and digests only
```

Then merge. The deploy's release check reads the staged values. If the
deploy failed on its check first, stage the named keys the same way and
re-run the whole run (`gh run rerun <run id>`). Its `ready` job then checks
again that the commit is still main's tip (`scripts/staging-gate.ts`), so a
newer deploy is never rolled back. Never use `--failed`, which reuses the old
`ready` answer, and never a manual dispatch, which always redeploys LiveKit.

The refused app rolled out no image, and the apps after it in the run were
not deployed, but staged secrets stay staged on all of them: Fly applies them
to the next machine that starts or updates, the running release included. If
the retry will not follow at once, put every app that still runs an older
release back to a configuration that release accepts, not only the refused
one. Re-stage the old values, unset any key it refuses, and check with
`fly secrets list` before you leave it. A
value in `[env]` changes in the fly config file, in the same PR.

## 6a. Move an existing owner credential off the web app (ISSUE-102)

Staging deployed before ISSUE-102 holds `MIGRATION_DATABASE_URL` as a secret
of the web app, so it has been in every web machine's environment. This is a
one-time owner step. Rotate the password rather than copy the old value,
because the old value was on web machines. Run it before the first deploy
of a main that includes ISSUE-102: that deploy's migrate step needs the
migrator app, and its web machines refuse to start while the web app still
holds the secret.

```
# Confirm the exposure first: prints the owner URL from a web machine.
fly ssh console -a daisy-debate-staging -C 'printenv MIGRATION_DATABASE_URL'

fly apps create daisy-debate-staging-migrate --org daisy-debate

# New owner password; set it only on the migrator app.
DAISY_MIGRATOR_PASSWORD="$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))')"
echo "ALTER ROLE daisy_migrator PASSWORD '$DAISY_MIGRATOR_PASSWORD';" \
  | fly postgres connect -a daisy-debate-staging-db -d daisy_debate_staging
# Same host, port, database and query string as the old owner URL;
# only the password differs.
fly secrets import -a daisy-debate-staging-migrate --stage <<SECRETS
MIGRATION_DATABASE_URL=postgres://daisy_migrator:$DAISY_MIGRATOR_PASSWORD@<host:port>/daisy_debate_staging?sslmode=disable
SECRETS
unset DAISY_MIGRATOR_PASSWORD

# Remove it from the web app. --stage keeps the running release up until
# the next deploy replaces its machines.
fly secrets unset -a daisy-debate-staging --stage MIGRATION_DATABASE_URL

fly tokens create deploy -a daisy-debate-staging-migrate --name github-actions-staging-migrate --expiry 8760h \
  | gh secret set FLY_MIGRATE_API_TOKEN
```

Verify after the next staging deploy:
`fly secrets list -a daisy-debate-staging` has no `MIGRATION_DATABASE_URL`,
`fly ssh console -a daisy-debate-staging -C 'printenv MIGRATION_DATABASE_URL'`
prints nothing and exits non-zero,
`fly machines list -a daisy-debate-staging-migrate` lists no machines, and
the "Deploy staging" run shows `migrate` then `deploy` green.

## 7. Verify

```
# Health
curl -sS https://beta.daisydebate.com/api/health/live
curl -sS https://beta.daisydebate.com/api/health/ready

# Sign-in email delivered: start a magic-link sign-in against the running
# app, then confirm Resend's dashboard shows the message as sent/delivered
# for that recipient. The recipient must be a real inbox: the sending
# domain is send-only (no MX), and Resend refuses reserved recipient
# domains such as example.com outright. If EMAIL_FROM uses
# onboarding@resend.dev (step 4 account-only path), this MUST be the
# Resend account's own email address — any other recipient gets a 403 and
# the email never sends. Otherwise use any real inbox you control under
# the verified sending domain.
curl -sS -X POST https://beta.daisydebate.com/api/auth/sign-in/magic-link \
  -H 'Content-Type: application/json' \
  -H 'Origin: https://beta.daisydebate.com' \
  -d '{"email":"you@yourdomain.example"}'

# Webhook event received: after the email above is delivered, check
# structured logs for an applied delivery event.
fly logs -a daisy-debate-staging --no-tail | grep -i 'mail.webhook\|delivery'
```

All three must show success before calling staging ready. Also re-run the
client-identity check from "Client identity on Fly" above.

## 8. Rollback

flyctl v0.4.105 has no dedicated rollback subcommand; redeploy a prior
release's image explicitly:

```
fly releases -a daisy-debate-staging --image     # find the prior release's image ref
fly deploy -a daisy-debate-staging --image <prior-image-ref>
```

Rolling back the web image never rolls back the schema: migrations are
forward-only. Staging does not stage them as expand/contract while it has no
users (DEC-304), so the previous release may not run against the newer schema;
read the PR's migration before rolling back across one, and prefer rolling
forward with a fix. Do not redeploy the migrator app to roll back.

Verify: `fly releases -a daisy-debate-staging` shows the rollback as the
newest release, and step 7's health checks pass again.

## 9. Destroy

```
fly apps destroy daisy-debate-staging --yes
fly apps destroy daisy-debate-staging-migrate --yes
fly apps destroy daisy-debate-staging-db --yes      # the Postgres machine and its volume (the recurring charge)
fly redis destroy daisy-debate-staging-redis --yes
```

Then delete the Resend webhook (`resend webhooks delete <id>`) and rotate
`FLY_API_TOKEN` and `FLY_MIGRATE_API_TOKEN` out of the GitHub repository
secrets (`fly tokens revoke`, `gh secret delete FLY_API_TOKEN`,
`gh secret delete FLY_MIGRATE_API_TOKEN`).

Verify: `fly status -a daisy-debate-staging`,
`fly status -a daisy-debate-staging-migrate` and
`fly status -a daisy-debate-staging-db` all return "app not found", and
`fly redis list` no longer lists the database.

## 10. Continuous deployment (GitHub Actions)

`.github/workflows/deploy-staging.yml` deploys a `main` push once its CI
gate job is green, checked out at the verified `head_sha`, or on manual
`workflow_dispatch`. It does not wait for Browser E2E
([ADR 0098](../decisions/0098-ci-gate-only-while-greenfield.md)). CI's
completion triggers it; `scripts/staging-gate.ts` reads the commit's CI run and
deploys only while the commit is still `main`'s tip: re-running an older
commit's CI never rolls staging back. The CI gate needs the dependency audit
job (ADR 0039), so a new advisory holds staging back and posts to
Incidents. The deploy job's `migrate` step deploys the migrator app
(`fly.migrate.toml`, `--update-only`) and its `deploy` step, which runs
only after `migrate` succeeds, deploys the web app. Every deploy step
builds its image on the GitHub runner (`--local-only`, ISSUE-542) and pushes
it to Fly's registry with that step's token. The steps share the runner's
Docker cache, so the job runs `next build` once. Fly's 4-CPU Depot builder
stalled `next build` at "Collecting page data" for 40 minutes, until it
dropped the connection; the same build takes about 30 s with room.
`scripts/verify-image-build.ts` fails a deploy step without `--local-only`.
The workflow needs six
repository secrets, each a deploy token scoped to one app and exposed only
on its own step: `FLY_API_TOKEN` (web), `FLY_MIGRATE_API_TOKEN`
(migrator), and `FLY_LIVEKIT_API_TOKEN`, `FLY_LIVEKIT_B_API_TOKEN`, `FLY_REALTIME_API_TOKEN` and
`FLY_MEDIA_WORKER_API_TOKEN`, which §11 creates. The first two:

```
fly tokens create deploy -a daisy-debate-staging --name github-actions-staging --expiry 8760h \
  | gh secret set FLY_API_TOKEN
fly tokens create deploy -a daisy-debate-staging-migrate --name github-actions-staging-migrate --expiry 8760h \
  | gh secret set FLY_MIGRATE_API_TOKEN
```

Each token can deploy only its own app; rotate one by re-running its
command.

Sentry source maps (ADR 0037) need one more repository secret, which only
the owner creates: `SENTRY_AUTH_TOKEN`, a Sentry token for org `2witstudios`
with the scopes `project:releases` and `org:read` and no others. Sentry's
Organization Tokens carry a fixed `org:ci` scope and offer no scope picker,
so create the token from an internal integration instead: Settings → Developer
Settings → Custom Integrations → Create New Integration → Internal Integration, named
for this deploy. Set Release to Admin (`project:releases`) and Organization to
Read (`org:read`), leave every other permission at No Access, save, and
create a token on it. Then:

```
gh secret set SENTRY_AUTH_TOKEN   # paste the token at the prompt; never echo it
```

Only the `migrate` and `deploy` steps hold it, and they pass it to the image
build as a BuildKit secret (`--build-secret`). It never becomes a build arg,
an image layer or a Fly secret. Until it exists, both steps pass an empty
secret and the build uploads nothing. To verify after setting it, re-run
Deploy staging. Its log shows `Successfully uploaded source maps to Sentry`,
and the release named by the full deployed commit lists its artifact bundles
in Sentry. The next daisy-web event shows source file and line. To rotate,
create a new token, re-run `gh secret set`, and revoke the old token in
Sentry.

Production is never deployed by this workflow: a human promotes an exact
candidate from the [production runbook](production-runbook.md#releasing-a-candidate),
in its own Fly organisation (DEC-253). Verify: the "Deploy staging" run is green after a main merge
and `/api/health/ready` answers at the staging hostname.

A failed deploy posts to the drive's Incidents channel, the same way
`ci.yml` reports CI failures. The workflow's `notify-drive` job runs when
the gate job or the deploy job fails and calls `scripts/notify-drive.ts
incidents --deploy daisy-debate-staging`. The message names the app, the
first failing step (`<job>.<step id>`, for example `deploy.readiness`), the
commit and the run URL. It never carries flyctl output, secrets or
database URLs. The job holds only the Incidents webhook URL and secret
(`PAGESPACE_INCIDENTS_WEBHOOK_URL`, `PAGESPACE_INCIDENTS_WEBHOOK_SECRET`,
the repository secrets `ci.yml` already uses), scoped to the step that
posts.

The separate `auth-alerts.yml` workflow (AUTH-7.7) needs `OPS_PROBE_TOKEN`
as a repository secret (the exact value set on the app above via `fly
secrets import`, step 5) alongside the same two Incidents webhook secrets;
see [auth-delivery.md](auth-delivery.md#alerting-auth-77).

## 11. Live Rounds: LiveKit, realtime and the capture worker (ISSUE-528)

The worker deploys without waiting for live capture, so a speech under way
records a gap (ADR 0094).

A Round needs three more apps (DEC-228, org sign-off DEC-229). Each has its
own committed config and its own app-scoped deploy token, and
`scripts/verify-deploy-config.ts` checks the configs and the workflow
steps (`SERVICE_APPS`).

| App                                 | Config                  | Image                                 | Network                                                                              | Secrets                                                                                         |
| ----------------------------------- | ----------------------- | ------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `daisy-debate-staging-livekit-b`    | `fly.livekit-b.toml`    | `infra/livekit/Dockerfile` (pinned)   | default 6PN (DEC-354)                                                                | Second node. Same keys and Redis.                                                               |
| `daisy-debate-staging-livekit`      | `fly.livekit.toml`      | `infra/livekit/Dockerfile` (pinned)   | default 6PN (DEC-230)                                                                | `LIVEKIT_KEYS` (`<key>: <secret>`)                                                              |
| `daisy-debate-staging-media-redis`  | `fly.media-redis.toml`  | `redis:8.6.1-alpine`                  | private 6PN, password, nothing persisted; the bus LiveKit and Egress share (BCAST-2) |                                                                                                 |     |
| `daisy-debate-staging-realtime`     | `fly.realtime.toml`     | `apps/web/Dockerfile`, `realtime`     | default 6PN (Postgres, Redis)                                                        | `DATABASE_URL` (`daisy_realtime`), `REDIS_URL`                                                  |
| `daisy-debate-staging-media-worker` | `fly.media-worker.toml` | `apps/web/Dockerfile`, `media-worker` | default 6PN (Postgres)                                                               | `MEDIA_WORKER_DATABASE_URL` (`daisy_media_worker`), `MEDIA_WORKER_SECRET`, `OPENROUTER_API_KEY` |

Realtime redeems the connect tickets the web app issues, and tickets are
namespaced, so `REDIS_NAMESPACE` lives only in the committed `[env]` of
`fly.toml` and `fly.realtime.toml`, with the same value, and never as a Fly
secret (a secret overrides `[env]`). An old `REDIS_NAMESPACE` secret on the web
app had every realtime socket rejected `auth_failed` until it was unset
(2026-10-24); `verify-service-apps.ts` checks the committed pair.

The web app adds `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (the LiveKit pair)
and `MEDIA_WORKER_SECRET` (the worker's value) as secrets, and
`LIVEKIT_URL`, `LIVEKIT_PUBLIC_URL`, `REALTIME_PUBLIC_URL`,
`COMPETITIVE_PROVIDER_CONCURRENCY`, `ROUND_BOT_WORKER_POLICY`,
`ROUND_JUDGING_POLICY`, `ROUND_ANALYSIS_POLICY` and `ASSISTANT_POLICY` in `fly.toml`.

**Media Redis.** LiveKit reads `REDIS_HOST` and `REDIS_PASSWORD` from Fly
secrets on `daisy-debate-staging-livekit`, not from `infra/livekit`, so a main
deploy keeps them (BCAST-2, superseding DEC-228). LiveKit needs this Redis while
it runs, so the app is never stopped when idle. To detach, run
`fly secrets unset REDIS_HOST REDIS_PASSWORD -a daisy-debate-staging-livekit`.

**Egress and storage.** `daisy-debate-staging-egress` (`fly.egress.toml`) holds its whole
config in the `EGRESS_CONFIG_BODY` secret and writes to the private Tigris bucket
`daisy-debate-staging-broadcast`, created with `fly storage create`. One machine, fitting one Round. Nothing wakes a stopped one, so start it before capturing (Stopping capture). Past it a Round runs uncaptured, and the debate is untouched.

**Web restarts stop capture (hold).** A Broadcast's or own Recording's stage page ends
its own Egress once the stage route has refused or failed for about 10 s, and media
captured after the last control-plane heartbeat is never published (ADR 0099). So a
web restart of 10 s or more during a live Round costs its audience a gap and its
Recording a stated gap. On staging, which runs one web machine, treat a web deploy as
part of the deployment hold: wait for live Rounds to end or accept the gap. Production
needs rolling web machines, so that a deploy never leaves the sweep down for 10 s and
never stops a Broadcast.

**Turning the pipeline on.** `deploy-staging.yml` deploys Egress, the Broadcast worker and
the Recording worker after the migration, each with its own app-scoped token. Before the
first such deploy, once:

1. Create the four tokens with `fly tokens create deploy -a <app>` and store them as the
   repository secrets `FLY_EGRESS_API_TOKEN`, `FLY_BROADCAST_WORKER_API_TOKEN`,
   `FLY_RECORDING_WORKER_API_TOKEN` and `FLY_AUDIENCE_PUBLISHER_API_TOKEN`, never printing them.
2. As the operator, before the merge that adds them (ADR 0080: the migrator has no
   `CREATEROLE`, and a migration whose guarded `CREATE ROLE` finds no role fails the deploy),
   create `daisy_broadcast_worker`, `daisy_recording_worker` and `daisy_audience_publisher`
   with `LOGIN` and a generated password, and grant each `CONNECT` on `daisy_debate_staging`, as step 2 of section 3 does
   for the other logins. Store the matching URL as the secret
   `BROADCAST_WORKER_DATABASE_URL` on the encoder or `RECORDING_WORKER_DATABASE_URL` on the
   recorder, or `AUDIENCE_PUBLISHER_DATABASE_URL` on the publisher. A worker refuses to start without its URL.
3. On `daisy-debate-staging-encoder`, set `BROADCAST_STORAGE_ENDPOINT` and the
   `BROADCAST_HOLD_*` and `BROADCAST_PUBLIC_*` secrets. On
   `daisy-debate-staging-recorder`, set `RECORDING_HOLD_*`; `fly storage create` already
   gave it `RECORDING_BUCKET_*`. On `daisy-debate-staging`, set the `RECORDING_BUCKET_*`
   secrets for signed playback.
   On `daisy-debate-staging-publisher`, set `AUDIENCE_PUBLISHER_DATABASE_URL` for the login
   `daisy_audience_publisher` from step 2,
   `REDIS_URL` and `REDIS_NAMESPACE` matching web, `BROADCAST_STORAGE_ENDPOINT`,
   `BROADCAST_PUBLIC_BUCKET`, `BROADCAST_PUBLIC_KEY`, `BROADCAST_PUBLIC_SECRET` and
   `BROADCAST_PUBLIC_ORIGIN`. It refuses to start without them.
4. `BROADCAST_CAPTURE` and `RECORDING_CAPTURE` go `on` in `fly.toml`'s `[env]`, read by the web app, with the commit that turns Watch on. Until that commit they are unset and a green deploy captures nothing.
   Start the capture machines. Nothing starts them for you, a deploy leaves a stopped machine
   stopped, and with them stopped a green deploy captures nothing (Stopping capture, below).
5. Set each bucket's CORS: the public bucket `GET` and `HEAD` from any origin, the
   Recording bucket `GET` and `HEAD` from the app's origin.

**Stopping capture.** Staging runs one Egress at performance-2x, the encoder at performance-2x
and the recorder at performance-1x, about the cost of those machines while they run. The owner
may stop them when not testing. Check first that no Round is live.

```bash
# Stop
for app in egress encoder recorder; do
  fly machine list -a daisy-debate-staging-$app --json | jq -r '.[].id' \
    | xargs -n1 fly machine stop -a daisy-debate-staging-$app
done
# Start
for app in egress encoder recorder; do
  fly machine list -a daisy-debate-staging-$app --json | jq -r '.[].id' \
    | xargs -n1 fly machine start -a daisy-debate-staging-$app
done
```

Egress's image launches Chrome once at boot, before its service starts (`infra/egress`), because a booted machine's first launch takes about 15 s and a Round's first speech would otherwise lose that long (ISSUE-1303). If that launch fails, Egress still starts, and only its first capture is slow.

While they are off, Rounds run and finish normally for everyone in them:

| Off      | A Round's seats | The audience                                                                                                                                                            |
| -------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Egress   | Unaffected      | No video. The reconciler retries and alerts `broadcast.egress.start_failed`; the page says the broadcast is starting, then interrupted or failed                        |
| Encoder  | Unaffected      | No video, and **a Broadcast cannot complete, so a ranked Round's public result, ratings and standings stay held until the encoder is started again**, when they release |
| Recorder | Unaffected      | A Recording stays processing until the recorder is started again                                                                                                        |

Start them before anything public, and before relying on a ranked result on a public page.

**Official feed.** The web app reads `BROADCAST_PUBLIC_ORIGIN`, the public bucket's
read origin (`https://<bucket>.t3.tigrisfiles.io`). The value is not secret, so
`fly.toml`'s `[env]` names it, beside `BROADCAST_CAPTURE` and `RECORDING_CAPTURE`, which
turn capture on for staging. Unset, no Round offers Stream this Round.

The Recording worker (`fly.recording-worker.toml`, app
`daisy-debate-staging-recorder`) writes to its own private bucket,
`daisy-debate-staging-recording`, with its own Tigris key: that key cannot read
the hold bucket, and neither the hold key nor the public key can read it (checked
by listing each way on 2026-11-03). Create it with
`fly storage create -a daisy-debate-staging-recorder -n daisy-debate-staging-recording`
and set the `RECORDING_BUCKET_*` secrets from what it prints. The worker reads the
hold through `RECORDING_HOLD_*`. The bucket needs a CORS rule allowing `GET` and
`HEAD` from the app's origin only, because players fetch signed Recording URLs
across origins.

The public broadcast bucket needs a CORS rule, or every browser player fails
with `manifestLoadError`: allow `GET` and `HEAD` from any origin, nothing else.
Objects there are public by design, and only the release step writes them. A
player on another origin is the only check that shows this; `curl` does not.

**Adding capacity (BCAST-2).** Each pressure has its own step. None of them changes
a Round already running, except where noted.

| Pressure                | Step                                                                                                                         | Limit and what shows it                                                                                                                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| More Broadcasts at once | `fly scale count <n> -a daisy-debate-staging-egress`, with `fly machine start` first if stopped                              | One Round per machine at 2 CPU, with `cpu_cost.web_cpu_cost: 2` in `EGRESS_CONFIG_BODY`; at Egress's default of 4 a 2-CPU machine admits nothing. A start with no capacity retries and raises `broadcast.egress.start_failed` |
| More releases to encode | `fly scale count <n> -a daisy-debate-staging-encoder`, or raise `BROADCAST_WORKER_SLOTS` (default 4, at most 32) per machine | `broadcast.release_failed`, or viewers falling behind the Round's delay                                                                                                                                                       |
| More Recording builds   | `fly scale count <n> -a daisy-debate-staging-recorder`                                                                       | Builds queue durably, so the cost of too few is a later Ready                                                                                                                                                                 |
| More people in Rounds   | `fly scale vm <size> -a daisy-debate-staging-livekit`, under the hold below                                                  | It restarts the machine, which ends every live call                                                                                                                                                                           |

Egress machines join through the shared media Redis and need nothing else. New
machines hold the app's existing secrets, since Fly secrets are app-wide.

LiveKit runs two nodes, each its own app, because a dedicated IPv4 belongs to an app and
every machine advertises it. A third is `bun scripts/livekit-node-config.ts <app> <ipv4> <size>
[memory]`, the same secrets, its own deploy step and token, a new org sign-off, and a third
entry in `LIVEKIT_URL` and `LIVEKIT_PUBLIC_URL`, paired by position. A room dies with its node:
the server retires it and the seats rejoin on the other (ADR 0110).

**Deployment hold (BCAST-2).** Nothing mechanical stops a deploy from interrupting a
live Round: a gate in the workflow is a deploy-rail change and needs human sign-off.
The hold is this procedure.

| Deploy                            | Effect on a live Round                                                                                                                                    | When it happens                                                                       |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| LiveKit                           | Ends every live call. A running Broadcast loses its source, and viewers see the slate                                                                     | A main merge that changes `infra/livekit` or `fly.livekit.toml`; **every manual run** |
| Web, realtime, capture worker     | Machines restart, with one machine each (`--ha=false`). A web restart of 10 s or more ends a running Broadcast's Egress and costs it a stated gap (below) | Every deploy                                                                          |
| Egress, encoder, Recording worker | Deployed by the workflow. Egress only when `fly.egress.toml` changes, since stopping it leaves a stated gap. The workers resume from durable state.       |
| Media Redis                       | Not in the workflow.                                                                                                                                      |

Before any merge to main on staging, since each one restarts web, and a web restart over 10 s costs a live Broadcast a stated gap; and before a manual run or a by-hand deploy of any row:

1. Look for anything live, on the database (`fly ssh console -a daisy-debate-staging-db`,
   then `psql`): `select count(*) from rounds where status in ('opening', 'active');`
   and `select count(*) from broadcasts where completed_at is null and stopped_at is null;`.
   A Broadcast's release can outlast its Round.
2. If it is not zero, hold: wait for those Rounds and their Broadcasts to end. A
   Round-long or scheduled release can hold a Broadcast for as long as its host chose.
3. If it cannot wait, say so on the PageSpace Incidents channel first, naming the
   Rounds, because their calls will end.

Never dispatch the deploy workflow "just to redeploy" while anything is live: it
redeploys LiveKit whatever changed. This hold is written, not yet rehearsed.

**LiveKit on Fly.** Browsers signal over `wss://daisy-debate-staging-livekit.fly.dev`
(fly-proxy terminates TLS on 443 and forwards to 7880). Media is UDP 7882,
with ICE over raw TCP 7881 as the fallback; both need the app's dedicated
IPv4, because shared IPv4 carries no UDP. Fly delivers public UDP only to a
socket bound to the `fly-global-services` address, which exists only on the
machine, so `infra/livekit/entrypoint.sh` resolves it at boot, binds the UDP
mux to it (`rtc.ips.includes`) and advertises `LIVEKIT_NODE_IP`, the
dedicated IPv4 written in `fly.livekit.toml`. Native clients inside Fly (the
capture worker, the web app's bot publisher) cannot complete ICE to that
anycast address, so LiveKit sits on the org's default 6PN and also binds and
advertises its 6PN address (`FLY_PRIVATE_IP`, `rtc.advertise_internal_ip`,
DEC-230). Proof (2026-10-24): `lk load-test` from outside Fly published and
received audio over UDP with 0% loss; `@livekit/rtc-node` on the worker
machine connected in 249 ms over 6PN; and two browsers played a full
two-person Round judged by the AI judge, and one played a bot, on
`daisy-debate-staging.fly.dev`. A main merge redeploys LiveKit only
when it changes `infra/livekit` or `fly.livekit.toml`, because a redeploy
ends every live call; a manual run always redeploys it.

Provision once:

```sh
fly apps create daisy-debate-staging-livekit --org daisy-debate   # default 6PN (DEC-230)
fly ips allocate-v4 -a daisy-debate-staging-livekit --yes   # dedicated, $2/month; write it to LIVEKIT_NODE_IP
fly ips allocate-v6 -a daisy-debate-staging-livekit
fly apps create daisy-debate-staging-realtime --org daisy-debate
fly apps create daisy-debate-staging-media-worker --org daisy-debate

# Random LiveKit pair: the server reads LIVEKIT_KEYS, the web app the pair.
KEY="API$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString("hex"))')"
SECRET="$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))')"
printf 'LIVEKIT_KEYS=%s: %s\n' "$KEY" "$SECRET" | fly secrets import -a daisy-debate-staging-livekit --stage

# Step 2 created daisy_realtime and daisy_media_worker, with CONNECT, and
# without passwords (ADR 0080). Set each password once, over SSH to the
# Postgres machine (`fly postgres connect` needs a terminal and hangs on
# piped input):
RT_PW="$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))')"
MW_PW="$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))')"
printf "ALTER ROLE daisy_realtime PASSWORD '%s';\nALTER ROLE daisy_media_worker PASSWORD '%s';\n" "$RT_PW" "$MW_PW" \
  | fly ssh console -a daisy-debate-staging-db \
      -C 'sh -c "psql -X -q -v ON_ERROR_STOP=1 postgres://postgres:\$OPERATOR_PASSWORD@localhost:5433/daisy_debate_staging"'
DB=daisy-debate-staging-db.internal:5432/daisy_debate_staging?sslmode=disable
fly secrets import -a daisy-debate-staging-realtime --stage <<SECRETS
DATABASE_URL=postgres://daisy_realtime:$RT_PW@$DB
REDIS_URL=<the web app's REDIS_URL>
SECRETS
MWS="$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"))')"
fly secrets import -a daisy-debate-staging-media-worker --stage <<SECRETS
MEDIA_WORKER_DATABASE_URL=postgres://daisy_media_worker:$MW_PW@$DB
MEDIA_WORKER_SECRET=$MWS
OPENROUTER_API_KEY=<the web app's OPENROUTER_API_KEY>
SECRETS
fly secrets import -a daisy-debate-staging --stage <<SECRETS
MEDIA_WORKER_SECRET=$MWS
LIVEKIT_API_KEY=$KEY
LIVEKIT_API_SECRET=$SECRET
SECRETS
unset KEY SECRET RT_PW MW_PW MWS

for app in livekit realtime media-worker; do
  fly tokens create deploy -a daisy-debate-staging-$app --name github-deploy-staging -x 87600h \
    | gh secret set "FLY_$(echo $app | tr a-z- A-Z_)_API_TOKEN"
done
```

The Postgres machine needs the size above; `fly postgres` machines are not
in a committed config, so set it once:

```sh
fly machine update <id> -a daisy-debate-staging-db --vm-size performance-2x --vm-memory 4096 --yes
```

**Availability probe.** Competitive maintenance finalizes nothing while
availability is unhealthy (ADR 0067), and availability is healthy only while
the public check-in probe succeeds, so a deployment that plays Rounds needs
`ATTENDANCE_PUBLIC_PROBE` on the web app. It names a synthetic Round, built
through the public routes as `apps/web/e2e/support/launch-probe-room.ts`
builds the browser suite's: three probe members claim the affirmative,
negative and judge seats, both speeches end with on-time check-ins, and the
Round is left awaiting its judge. The secret is
`{"origin","roundId","segmentId","participantId","cookie"}`, where the
segment is the last speech, the participant the negative seat and the cookie
that member's session. Maintenance leaves the configured Round out (ISSUE-530),
so it stays active and the probe's replayed receipt stays valid; the session
slides with use. Recreate it only if the Round or the member is removed.

Then run the workflow manually once (`gh workflow run deploy-staging.yml`),
which deploys all five apps in order: migrator, LiveKit, realtime, web, the
capture worker. Verify: `fly status` shows one passing machine per app,
`https://daisy-debate-staging-realtime.fly.dev/health/ready` and
`https://daisy-debate-staging-livekit.fly.dev/` answer, and
`fly logs -a daisy-debate-staging-media-worker` shows `server.ready`
(the worker refuses to start, logging `server.shutdown` with its cause, on
missing configuration or a broader database login). Destroy with `fly apps
destroy` for each app, then `gh secret delete` for its token.

## 12. Admin app (BETA-H, ADR 0077)

The admin app (`apps/admin`) and its release-only migrator are two more Fly
apps built from this image: the `admin` and `admin-migrate` stages of
`apps/web/Dockerfile`, configured by `fly.admin.toml` and
`fly.admin-migrate.toml`. The admin app runs on the org's default 6PN with no
`[http_service]` and no public address; the owner reaches it through private Tailscale HTTPS Serve. See
[private mobile admin](private-admin.md) for initial volume adoption before
merge, targeted stop-first deploys, renewal, mobile enrollment and rollback.
Its database, `daisy_admin`, sits on the existing staging cluster with its
own owner and runtime roles and no PUBLIC CONNECT (a separate production
cluster is a production gate, ADR 0077).

Until the owner creates the apps and their deploy tokens, `deploy-staging.yml`
skips both admin steps: each runs only when its token
(`FLY_ADMIN_MIGRATE_API_TOKEN`, `FLY_ADMIN_API_TOKEN`) is set, and the admin
deploy also waits for the migrator's. Once both exist, every merge deploys the
migrator (`--update-only`) and then the one persistent admin machine
(`--only-machines`, `--strategy immediate`, `--no-public-ips`).

Provisioned on staging 2026-10-27 (BETA-H) under DEC-250, the 6PN sign-off
of step 0, which the orchestrator recorded on the owner's behalf; it stays
open until the owner confirms or overrules it, and an overrule removes both
admin apps. To recreate them, the operator runs the steps below in one shell
session, because steps 1 and 2 share the generated passwords (in a new shell
they are empty, and the resulting URLs would still look valid). Role
passwords and keys are generated in the shell and piped straight into psql
and `fly secrets import`, never printed or pasted into chat, PageSpace or
commits.

```sh
# 0. Owner sign-off (bun decision:record, confirmed by the owner; on staging
#    DEC-250, recorded on the owner's behalf and pending confirmation):
#    - admit daisy-debate-staging-admin and daisy-debate-staging-admin-migrate to the default 6PN;
#    - allow web to listen on its resolved 6PN address :8081, for the signed operator API only.

# 1. Admin database and roles on the existing cluster, over SSH to the
#    Postgres machine as superuser `postgres` with the machine's own
#    $OPERATOR_PASSWORD, as in the provisioning block above.
#    Passwords are generated in the shell and piped, never printed; psql's
#    output is discarded because an error line would echo the statement.
gen() { bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))'; }
OWN_PW="$(gen)"; APP_PW="$(gen)"
printf "CREATE ROLE daisy_admin_owner LOGIN PASSWORD '%s';\nCREATE ROLE daisy_admin_app LOGIN PASSWORD '%s';\nCREATE DATABASE daisy_admin OWNER daisy_admin_owner;\nREVOKE CONNECT, TEMPORARY ON DATABASE daisy_admin FROM PUBLIC;\nGRANT CONNECT ON DATABASE daisy_admin TO daisy_admin_owner, daisy_admin_app;\n" "$OWN_PW" "$APP_PW" \
  | fly ssh console -a daisy-debate-staging-db \
      -C 'sh -c "psql -X -q -v ON_ERROR_STOP=1 postgres://postgres:\$OPERATOR_PASSWORD@localhost:5433/postgres"' >/dev/null 2>&1 \
  && echo created
#    Verify from the catalog: every row must be false.
echo "SELECT r, d, has_database_privilege(r, d, 'CONNECT') FROM (VALUES ('daisy_admin_app','daisy_debate_staging'), ('daisy_admin_owner','daisy_debate_staging'), ('daisy_web','daisy_admin'), ('daisy_realtime','daisy_admin'), ('daisy_media_worker','daisy_admin')) v(r, d);" \
  | fly ssh console -a daisy-debate-staging-db \
      -C 'sh -c "psql -X -q postgres://postgres:\$OPERATOR_PASSWORD@localhost:5433/postgres"'
#    The admin baseline migration grants daisy_admin_app its table privileges (audit: INSERT/SELECT only).

# 2. Admin apps and their database secrets (staged; applied by the first deploy)
fly apps create daisy-debate-staging-admin --org daisy-debate
fly apps create daisy-debate-staging-admin-migrate --org daisy-debate
DB=daisy-debate-staging-db.internal:5432/daisy_admin?sslmode=disable
printf 'ADMIN_MIGRATION_DATABASE_URL=postgres://daisy_admin_owner:%s@%s\n' "$OWN_PW" "$DB" \
  | fly secrets import --stage -a daisy-debate-staging-admin-migrate
ATT="$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"))')"
printf 'ADMIN_DATABASE_URL=postgres://daisy_admin_app:%s@%s\nADMIN_ATTEMPT_KEY=%s\n' "$APP_PW" "$DB" "$ATT" \
  | fly secrets import --stage -a daisy-debate-staging-admin
unset OWN_PW APP_PW ATT

# 3. One operator key into both apps, one shell variable piped to each app,
#    never printed. Web
#    reads OPERATOR_API_KEYS (kid:key); the admin app needs OPERATOR_API_KEY_ID
#    and OPERATOR_API_KEY together, because it refuses a partial set of its
#    four operator settings. OPERATOR_AUDIENCE and OPERATOR_LISTEN_HOST are
#    committed [env] in fly.toml; OPERATOR_API_URL and OPERATOR_AUDIENCE in fly.admin.toml.
KID=k$(date -u +%Y%m%d)
KEY="$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"))')"
printf 'OPERATOR_API_KEYS=%s:%s\n' "$KID" "$KEY" | fly secrets import --stage -a daisy-debate-staging
printf 'OPERATOR_API_KEY_ID=%s\nOPERATOR_API_KEY=%s\n' "$KID" "$KEY" | fly secrets import --stage -a daisy-debate-staging-admin
unset KEY
#    Each app applies its staged key on its next deploy: the admin app's
#    first deploy below, and web's next deploy-staging run, which starts the
#    operator listener. Until web deploys, the accounts screen cannot reach it.
#    BETA_NOTIFY_EMAIL (the owner digest address) is optional and set the same way.

# 4. Deploy tokens, then the first deploys (CI deploys both on every merge after this)
for app in admin-migrate admin; do
  fly tokens create deploy -a daisy-debate-staging-$app --name github-deploy-staging -x 87600h \
    | gh secret set "FLY_$(echo $app | tr a-z- A-Z_)_API_TOKEN"
done
fly deploy -c fly.admin-migrate.toml --remote-only --update-only  # release_command migrates; leaves no runtime machine
# Admin: follow private-admin.md initial volume adoption, then targeted deploy.
fly ips list -a daisy-debate-staging-admin                        # must show no public address

# 5. Owner enrollment and access, only after private-admin.md live activation gates
# A genuinely fresh database has no owner: initial enrollment omits mode flags.
# Run privately in the new machine console only when the owner is ready:
#   bun /app/apps/admin/src/scripts/operator-enroll.ts --name owner
# Existing staging already has owner: use --name owner --additional instead.
# Never capture the bearer link or use --replace for mobile setup.
```

**Fresh app bootstrap (not existing-machine adoption).** After the human
processor gate in [private admin operations](private-admin.md), the database,
least-privilege roles, app secrets and admin migrations above must exist.
Build/push the reviewed admin image, verify Linux amd64 and its exact commit,
and set `admin_candidate_image` to its immutable registry digest. A new app
has neither an old machine nor node state; do not use the clone procedure:

```sh
fly volumes create admin_tailscale_state -a daisy-debate-staging-admin \
  --region ord --size 1
# Encryption is the default; never pass --no-encryption.
# Set admin_new_volume to the non-secret volume ID just printed.
if [ -z "${admin_new_volume:-}" ] || [ -z "${admin_candidate_image:-}" ]; then
  echo "Set the volume ID and reviewed image digest before bootstrap" >&2
  exit 1
fi
fly machine run "$admin_candidate_image" -c fly.admin.toml -a daisy-debate-staging-admin \
  --name daisy-admin-private --region ord --vm-size shared-cpu-1x --vm-memory 512 \
  --volume "$admin_new_volume:/var/lib/tailscale" --restart on-failure \
  --metadata fly_platform_version=v2 --metadata fly_process_group=app \
  --env ADMIN_ORIGIN=https://daisy-admin.tail51baf2.ts.net \
  --env ADMIN_HOST=127.0.0.1 --env ADMIN_PORT=8080 \
  --env OPERATOR_API_URL=http://daisy-debate-staging.internal:8081 \
  --env OPERATOR_AUDIENCE=daisy-web:staging
```

No port/service flags are supplied: verify no public services/IP and exactly
one managed machine with the volume before registration. The app secrets are
injected by Fly. Follow the private registration/Serve checks in
[private admin operations](private-admin.md), then use initial enrollment only
for a database with no owner. If the existing owner/database survived a machine
rebuild, use `--additional`; never replace or revoke it as bootstrap. After
this first machine exists, normal deployments use the validated single-target
procedure. The retained-old-machine adoption/rollback path applies only when
an old machine actually exists.

**6PN posture.** Admitting `daisy-debate-staging-admin` and
`daisy-debate-staging-admin-migrate` to the default 6PN, and the web listener
on its resolved 6PN address `:8081`, needs the owner sign-off of step 0, as
with DEC-229 and DEC-230. The private network only limits who can try: every
admin request is authenticated by its passkey session and authorized by
`authorizeOperator`, and every operator API request by its signature.

**Lost passkey.** `fly ssh console -a daisy-debate-staging-admin -C "bun
/app/apps/admin/src/scripts/operator-enroll.ts --name owner --replace"` mints a
replacement link; consuming it revokes every earlier passkey and session.

**Owner mobile access.** The `owner` operator already exists. Follow
[private mobile admin](private-admin.md) to register the persistent Tailscale
node, then issue `--name owner --additional` privately when the owner is ready.
Existing credentials stay stored and unrevoked; never substitute `--replace`
for this setup. The owner performs the biometric ceremony, signs in and views
Pending; fixture proof covers approval, while any live account approval is a
separate deliberate owner action.

**Approval smoke proof (ISSUE-685, 2026-10-27; DEC-255).** A browser journey across
both apps in CI is out of scope: it would need the production web build and
its PostgreSQL and Redis inside the admin E2E job, and the real 6PN topology
exists only on Fly. The proof splits instead:

- **On staging:** the admin app over `fly proxy`, a passkey session, then
  approve and revoke of a synthetic tester (`beta_smoke_685b`, a
  `delivered+…@resend.dev` address) through web's signed listener. Web
  logged `operator.command.applied` twice. The account's events read
  `pending → approved → revoked` with the `operator:daisy-admin/<id>`
  principal, and the approval email was cancelled as `not-owed` once the
  revoke landed.
- **In CI:** `apps/web/e2e/beta.e2e.ts` proves an approved account reaches
  `/play` on its next request, and `apps/admin/e2e/operator-journey.e2e.ts`
  proves the admin journey against a verifying stand-in.

A tester without an adult age record is refused with `INVARIANT`
(ISSUE-664): the account must finish onboarding before approval. The first
synthetic tester, `beta_smoke_685`, was created without one, was refused, and
was then revoked. Both testers stay on staging, revoked. Their addresses are
Resend's test inbox, not a person's, and nobody can sign in as them.

## Staging data inventory (ISSUE-169, 2026-09-28)

A row-by-row read of `daisy-debate-staging-db` (read-only except the one
revocation below) found 5 `users` rows, 5 `session` rows, 5 `passkey` rows
and 29 `verification` rows. Attributed:

- **2 synthetic seed users** (`r1s2t3u4v5w6x7y8z9a0b1c2`,
  `p5q6r7s8t9u0v1w2x3y4z5a6`, `restore-rehearsal-{a,b}@example.test`) —
  `scripts/staging-restore-seed.ts`'s AUTH-7.6 rehearsal fixtures, RFC 2606
  `@example.test` addresses, never delivered. No action needed.
- **3 real users**, each an owner-operated account used for the epic's own
  manual verification steps (sender-DNS/delivery checks, AUTH-6.6's
  real-device passkey rows, and the AUTH-7.8 staging security probe) — not
  a third party's data. Classification: category `personal` (email
  address), visibility `private`, purpose "operator verification of a
  staging deployment," lawful basis the account owner's own data and
  action, retention tied to the staging environment's own lifecycle (reset
  under AUTH-7.6's restore rehearsal, not a fixed calendar date). Left in
  place: they may still be in active use for continued manual verification,
  and deleting another operator's own account is not this review's call to
  make; the owner can remove them whenever staging is next reset.
- **3 matching `passkey` rows**, one per real user above — the AUTH-6.6
  real-device credentials. Same classification and disposition.
- **29 `verification` rows**, all short-lived (5-minute) magic-link or
  session-verification tokens tied to the same three real users' sign-ins,
  every one already past its `expires_at` at read time and within
  `retentionTargets`' 24-hour grace window (`docs/operations/auth-delivery.md`)
  — due for the next retention sweep to prune, not a stale backlog. The
  `identifier` column itself carries only an opaque token or a keyed hash,
  never a raw address; the real email lives in the `value` column exactly
  as every other environment's verification rows do (ADR 0019). No action
  needed beyond letting the existing sweep run.
- **The exposed 2026-09-27 staging session, revoked.** Two live, non-seed
  `session` rows created 2026-09-27 (13:05 and 23:03 UTC) belonged to the
  real users above and matched the session the owner pasted into a chat
  during the AUTH-7.8 cookie-attribute verification step, with no prior
  record that either was signed out. Both were deleted directly
  (`DELETE FROM session WHERE id IN (...)`) on 2026-09-28; the remaining
  `session` rows are the two synthetic seed sessions and one from
  2026-09-28T00:53 tied to a still-plausibly-active verification pass, left
  untouched.

No row found carries anything beyond an email address and standard auth
credential material (hashed/opaque tokens, WebAuthn public-key material) —
no name, payment detail, or other sensitive-category field.
