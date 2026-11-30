# Failure drills (LAUNCH-8)

What a live Round does when one of Daisy's single-machine components dies,
what CI proves of it, and the one-step drill the owner runs on staging to prove
it there. The rule for web and the database is
[ADR 0968](../decisions/0968-governance-lapse-holds-the-round.md); for Redis
and the media workers it is
[ADR 0973](../decisions/0973-redis-and-capture-loss-never-hold-the-round.md). It builds on
the platform incident ([ADR 0110](../decisions/0110-disposable-vendor-room.md),
[Round platform incident](../architecture/round-platform-incident.md)) and the
microphone cut-off ([ADR 0943](../decisions/0943-web-outage-closes-every-microphone.md)).
The LiveKit node-kill drill is separate and nightly in CI
([testing](../development/testing.md)).

**Agents never run a drill.** Stopping a staging machine or emptying staging's
Redis is the owner's action: LAUNCH-8.h1 to LAUNCH-8.h5, one per component.

## The promise

| Component dies | What a member in a live Round sees                                                                                                                                                                       | What the Round does                                                                                                                                                                                                                                                                                                             | Proven in CI                                                                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL     | "Reconnecting to the round" within about 5 s; the microphone closes within 11 s; once Daisy is back, "Daisy lost contact with this Round. The clock stopped, and your time is safe." and a 5 s countdown | **Pauses** from the lapse (5 s after web last renewed governance). Web back within 90 s of the lapse: **resumes** 5 s after, same speech, the lost time returned from the speaker's last confirmed audio. Later: **ends** as the platform's (abandoned, `recovery_bound`, refunded, no outcome, no rating). Nobody forfeits     | `apps/web/integration/round-control-outage.integration.ts` (real PostgreSQL behind a fault proxy, both outcomes)                                               |
| Web            | The same                                                                                                                                                                                                 | The same rule: a web outage and a database outage are one lapse                                                                                                                                                                                                                                                                 | `apps/web/e2e/service-outage.e2e.ts` (SIGKILL mid-speech, Isolated Room Launch)                                                                                |
| Realtime       | Nothing in the room: the page reads the Round every 5 s while its socket is down, and reconnects within 30 s of realtime's return                                                                        | **Continues** untouched: realtime carries delivery only. Attendance excuses the span (`realtime_stale`)                                                                                                                                                                                                                         | `apps/web/e2e/service-outage.e2e.ts` (SIGKILL mid-Round)                                                                                                       |
| Redis          | Nothing in the room: pages keep reading the Round and checking in, and the media stays connected. A page whose socket drops reads the Round every 5 s until Redis is back                                | **Continues** untouched, unreachable, stalled (each command refused after 1 s) or emptied: no hold, no notice. Web stays ready. Rebuilt by their writers: rate-limit windows at once, capture's heard report within 10 s, presence within 20 s, a realtime ticket on the next connect                                           | `apps/web/e2e/service-outage.e2e.ts` (severed, stalled and emptied mid-speech, Isolated Room Launch)                                                           |
| Media worker   | Nothing in the room: both members still hear each other. The live transcript stops until a worker takes the session over. At the end, the receipt says why if there is no result                         | **Continues**: no hold. Capture is lost from the death until a worker takes the session over (the 15 s lease, then discovery within 1 s), and that span is the platform's. Over 5% of the Round's speech lost: **ends** as the platform's (`capture_shortfall`, refunded, no outcome, no rating). Within it: the AI judge rules | `apps/web/e2e/service-outage.e2e.ts` (capture SIGKILL mid-speech); `packages/db/integration/capture-coverage.integration.ts` (the lost span is the platform's) |

Every bound here is provisional until the owner's drills record it on staging
([ADR 0110](../decisions/0110-disposable-vendor-room.md)).

## Running a drill

Prerequisites: your own `fly` login with access to the `daisy-debate` org, and
a two-account Round live and mid-speech on `beta.daisydebate.com`, with both
members in the room with their microphones on. Then, from the repository root:

```sh
bun drill:staging database          # or web, realtime, media-worker
bun drill:staging web --hold 95     # past the recovery bound: the Round ends
bun drill:staging redis             # the owner empties staging's Redis at its prompt
```

The drill (`scripts/staging-drill.ts`, plan in `scripts/staging-drill-plan.ts`):

1. lists the component's app and refuses unless exactly one machine is started
   (`daisy-debate-staging-db`, `daisy-debate-staging`,
   `daisy-debate-staging-realtime` or `daisy-debate-staging-media-worker`,
   and no other app);
2. prints the checklist below and refuses unless the component is ready;
3. stops the machine with SIGKILL, a crash rather than a drain;
4. holds it down (default 30 s, at most 300 s); web and realtime may be
   started earlier by Fly's proxy on an incoming request, which the drill
   reports;
5. starts it again and polls readiness each second (web's readiness, which
   needs PostgreSQL, for the database; realtime's own for realtime; the media
   worker has no service, so its machine started is all the drill sees);
6. prints JSON lines `drill.killed`, `drill.started` and `drill.recovered`
   (or `drill.unrecovered` after 120 s) with the timings.

It runs only `fly machines list`, `fly machine stop --signal SIGKILL` and
`fly machine start`. It never destroys, scales, deploys or touches secrets or
volumes. Record the timings and each checklist line on your LAUNCH-8.h leaf.

**Redis is different.** Staging's Redis is Upstash: there is no machine to
stop, and the only flyctl verbs that change it reset its password (a secret)
or destroy it. So `bun drill:staging redis` runs no fly command. It prints the
checklist, refuses unless web is ready, and asks you to empty the database:
`fly redis dashboard daisy-debate`, open `daisy-debate-staging-redis`, run
`FLUSHDB` in its CLI, and press Enter. It then reads web's readiness each
second for 60 s and prints `drill.flushed` and `drill.recovered` (or
`drill.unrecovered` with the count of unready reads). Redis unreachable or
stalled cannot be drilled on staging; CI proves both.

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

### Media worker

- The Round is untouched: no hold, no notice, the clock runs, and both
  members still hear each other.
- The speaker's live transcript stops at the kill. Once the dead worker's
  lease runs out (15 s after its last renewal), the started worker takes the
  session over (`server.ready`, then the session's `media.capture` events).
- At the Round's end, the speech lost in between is the platform's. Over 5% of
  the Round's speech: the Round ends as the platform's (completed, no result,
  no rating, refunded), and the receipt reads "Daisy lost too much of the
  transcript for the AI judge to rule". Within it: the AI judge rules with
  the gaps stated.
- Nobody is ruled absent and nobody forfeits.
- The floor guard runs in this worker: do not drill web at the same time.
- Recording and broadcast are separate apps and untouched. The recording
  worker builds after the Round and retries under its job lease; the
  broadcast worker's death stalls the public stream until a slot takes its
  30 s lease over.

### Redis

- The Round is untouched: no hold, no notice, the clock runs; both pages
  keep reading the Round and checking in.
- Web stays ready throughout (the drill's 60 s watch).
- Rebuilt by their writers: capture's heard reports within 10 s, presence
  within 20 s, rate-limit windows at once (empty), a realtime ticket on the
  next connect, audience counts from zero.
- Nobody is ruled absent, nobody forfeits, and no `round.incident.opened`.
- Operator nonces are lost with the keys (ISSUE-1611): run no operator
  action during the drill.

## If it fails

A drill whose component is not ready 120 s after its start, or a Redis drill
in which web was not ready throughout, is an incident: post on the Incidents
channel and restore staging with `fly machine start`. A Round that runs its
clock on, holds for Redis or the media worker, forfeits anybody, or does not
end or resume as above is a product bug: file it under Issues → Bugs with the drill's JSON
lines, and post on the Delivery channel.
