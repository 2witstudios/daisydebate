# 0940: Each app's release checks its configuration before rollout

Status: accepted (slice release-safety, tasks LAUNCH-2 and LAUNCH-2.h; closes
ISSUE-620). Amends §4 and §6 of
[ADR 0041](0041-migration-credential-in-a-release-only-app.md): the web app
now has a release command, and it never migrates.

## Context

On 2026-10-26, #392 made `ROOM_POLICY` strict. The staging secret still had
the old `maxOpenRooms` key, so the new image threw `Invalid server
configuration: ROOM_POLICY` at boot. Fly's health checks timed out, and the
only web machine was left stopped on the new image until someone fixed the
secret by hand. The deploy job reported only a health-check timeout.

Any configuration schema change can do this to any app: a worker, realtime, or
the admin app. Web reads its auth and mail configuration on first use, so a
refused auth secret did not even fail the boot: it failed the first sign-in.

ADR 0041 §4 kept every release command off the web app, because a migration
there would put the owner credential among the web secrets (Fly secrets are
app-wide). That rule also closed the one Fly hook that runs before machines
change.

## Decision

1. **Every app built from `apps/web/Dockerfile` releases through its own
   configuration check.** Its fly config sets `[deploy] release_command =
"bun /app/apps/<app>/src/release-check.ts"`. Fly runs it from the new
   image, in a temporary machine that holds the app's secrets and `[env]`
   (staged secrets included), before it updates any machine. A non-zero exit
   aborts the deploy and leaves every machine on the release it was running.
   This covers web, realtime, the media, broadcast and recording workers, the
   audience publisher, the log shipper and the admin app. The migrators keep
   their migration as their release command; it reads its own configuration
   first. LiveKit, Egress, ClickHouse and media Redis are pinned third-party
   images with no Daisy schema.
2. **The check runs every reader the process runs**, at boot or on first use:
   web runs server, auth, mail, mail capture and start options. A test fails if
   the web composition gains a `read…(env)` reader the check does not run.
3. **A refusal names keys, never values.** `packages/config` turns a schema's
   issues into **configuration problems**: the keys that are _missing_ (absent;
   a blank value is present, so malformed) and the keys that are _malformed_, with unknown keys of a strict
   policy named under it (`ROOM_POLICY.maxOpenRooms`). Every reader the checks
   run throws that refusal, and its message still lists names only. A reader
   that fails any other way is reported as failed, without its message. The
   admin app takes `@daisy/config` for tests only (ADR 0043), so its check
   prints the names its own readers refuse, without the split.
4. **No release command migrates outside the two migrators.**
   `scripts/verify-deploy-config.ts` requires each built app's exact
   check command, and that its source exists. A migration command anywhere
   else therefore fails the check, which is a stronger form of ADR 0041 §4.
5. **A changed schema is staged before the deploy.** The PR names every secret
   the deploy needs. The operator stages it with
   `fly secrets import --stage` (or `fly secrets set --stage`), which does not
   restart anything, and the deploy that follows checks the staged value
   before rollout ([deploy-staging](../operations/deploy-staging.md#changing-configuration)).

## Consequences

- A deploy whose configuration the new image refuses fails at that app's
  step. The run log names the app, the reader and the keys. Apps deployed
  earlier in the same run stay on the new release; that is the existing
  rolling-deploy rule, under which the newer release must already work beside
  the older one.
- Each release of each built app boots one short-lived machine. A parse takes
  a second or two of a `shared-cpu-1x` machine.
- Fly destroys the release machine when the check exits. It holds only the
  app's own secrets, never another app's and never the owner credential.
- This changes the deploy rail, so a human signs it off: LAUNCH-2.h (owner)
  reads the first staging deploy that runs it and the first production
  promotion. Agents never self-approve it.
- Rejected: an ephemeral `fly machine run` preflight before the migrator.
  It would need images pushed in a separate pass, and its exit status read
  back by polling. It also cannot see a staged secret the way a release does.
  The Fly release command is the platform's own pre-rollout hook.
- Rejected: a CI gate that parses PR descriptions for secret changes. The
  check makes a forgotten secret fail loudly by name, so the safety no longer
  depends on the PR text.
