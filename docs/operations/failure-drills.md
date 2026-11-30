# Failure drills (LAUNCH-8)

What a live Round does when one of Daisy's single-machine components dies,
what CI proves of it, and the one-step drill the owner runs on staging to prove
it there. The rule for web and the database is
[ADR 0968](../decisions/0968-governance-lapse-holds-the-round.md). It builds on
the platform incident ([ADR 0110](../decisions/0110-disposable-vendor-room.md),
[Round platform incident](../architecture/round-platform-incident.md)) and the
microphone cut-off ([ADR 0943](../decisions/0943-web-outage-closes-every-microphone.md)).
The LiveKit node-kill drill is separate and nightly in CI
([testing](../development/testing.md)).

**Agents never run a drill.** Stopping a staging machine is the owner's
action: LAUNCH-8.h1 to LAUNCH-8.h3, one per component.

## The promise

| Component dies | What a member in a live Round sees                                                                                                                                                                       | What the Round does                                                                                                                                                                                                                                                                                                         | Proven in CI                                                                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| PostgreSQL     | "Reconnecting to the round" within about 5 s; the microphone closes within 11 s; once Daisy is back, "Daisy lost contact with this Round. The clock stopped, and your time is safe." and a 5 s countdown | **Pauses** from the lapse (5 s after web last renewed governance). Web back within 90 s of the lapse: **resumes** 5 s after, same speech, the lost time returned from the speaker's last confirmed audio. Later: **ends** as the platform's (abandoned, `recovery_bound`, refunded, no outcome, no rating). Nobody forfeits | `apps/web/integration/round-control-outage.integration.ts` (real PostgreSQL behind a fault proxy, both outcomes) |
| Web            | The same                                                                                                                                                                                                 | The same rule: a web outage and a database outage are one lapse                                                                                                                                                                                                                                                             | `apps/web/e2e/service-outage.e2e.ts` (SIGKILL mid-speech, Isolated Room Launch)                                  |
| Realtime       | Nothing in the room: the page reads the Round every 5 s while its socket is down, and reconnects within 30 s of realtime's return                                                                        | **Continues** untouched: realtime carries delivery only. Attendance excuses the span (`realtime_stale`)                                                                                                                                                                                                                     | `apps/web/e2e/service-outage.e2e.ts` (SIGKILL mid-Round)                                                         |
| Redis          | Not yet stated (LAUNCH-8.8): every Round read and command is refused while it is gone                                                                                                                    | Not yet stated (LAUNCH-8.8)                                                                                                                                                                                                                                                                                                 | none                                                                                                             |
| Media worker   | Not yet stated (LAUNCH-8.9)                                                                                                                                                                              | Not yet stated (LAUNCH-8.9): no pause; transcript lost while it is down                                                                                                                                                                                                                                                     | none                                                                                                             |

Every bound here is provisional until the owner's drills record it on staging
([ADR 0110](../decisions/0110-disposable-vendor-room.md)).

## Running a drill

Prerequisites: your own `fly` login with access to the `daisy-debate` org, and
a two-account Round live and mid-speech on `beta.daisydebate.com`, with both
members in the room with their microphones on. Then, from the repository root:

```sh
bun drill:staging database          # or web, or realtime
bun drill:staging web --hold 95     # past the recovery bound: the Round ends
```

The drill (`scripts/staging-drill.ts`, plan in `scripts/staging-drill-plan.ts`):

1. lists the component's app and refuses unless exactly one machine is started
   (`daisy-debate-staging-db`, `daisy-debate-staging` or
   `daisy-debate-staging-realtime`, and no other app);
2. prints the checklist below and refuses unless the component is ready;
3. stops the machine with SIGKILL, a crash rather than a drain;
4. holds it down (default 30 s, at most 300 s); web and realtime may be
   started earlier by Fly's proxy on an incoming request, which the drill
   reports;
5. starts it again and polls readiness each second (web's readiness, which
   needs PostgreSQL, for the database; realtime's own for realtime);
6. prints JSON lines `drill.killed`, `drill.started` and `drill.recovered`
   (or `drill.unrecovered` after 120 s) with the timings.

It runs only `fly machines list`, `fly machine stop --signal SIGKILL` and
`fly machine start`. It never destroys, scales, deploys or touches secrets or
volumes. Record the timings and each checklist line on your LAUNCH-8.h leaf.

## Checklist

### Database and web

- Both pages show "Reconnecting to the round". LiveKit audio stays connected.
- Within 11 s of web's last renewal, the floor guard closes the speaker's
  microphone (and every camera): `media.floor.lapsed`, `media.floor.closed`
  in the media worker's logs.
- The speech's clock does not run on: once Daisy is back, the same speech is
  open with its time returned.
- A hold within the bound: a 5 s countdown from web's return, then the
  speech resumes. Logs: `round.incident.opened` (and one Sentry alert), then
  `round.media.floor_resumed`.
- A hold at or past the bound: the Round ends as the platform's, abandoned and
  refunded, with no rating. Log: `round.incident.ended`.
- Nobody is ruled absent and nobody forfeits.
- Expected recovery: Postgres is ready about 20 s after its start, and web
  about 10 s after its start (readiness p95 9.28 s, deploy-staging "Always-on
  behavior"). The Round resumes 5 s after web governs again.

### Realtime

- The Round is untouched: no notice, no hold, and the clock and microphones
  carry on.
- Pages stay current by reading the Round every 5 s.
- Once realtime is ready, each page reconnects within 30 s (jittered backoff)
  and re-reads the Round.
- Nobody is ruled absent. Attendance samples read `realtime_stale`.

## If it fails

A drill whose component is not ready 120 s after its start is an incident:
post on the Incidents channel and restore staging with `fly machine start`. A
Round that runs its clock on, forfeits anybody, or does not end or resume as
above is a product bug: file it under Issues → Bugs with the drill's JSON
lines, and post on the Delivery channel.
