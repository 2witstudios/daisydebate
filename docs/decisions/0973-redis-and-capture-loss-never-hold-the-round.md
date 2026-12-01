# 0973: Redis and capture loss never hold the Round

Status: accepted (mission LAUNCH-8, slice failure-drills-2, tasks LAUNCH-8.8a
to LAUNCH-8.9c). The rules and bounds are decisions recorded on the owner's
behalf in the plan (Plans/failure-drills-2). Follows
[ADR 0968](0968-governance-lapse-holds-the-round.md), which covered the
database, web and realtime. Amends the attribution of capture gaps in
[ADR 0110](0110-disposable-vendor-room.md) and the "no local fallback" of the
shared rate limiter for the Round's own routes.

## Context

ADR 0968 left two single-machine components without a stated promise.

**Redis** holds only expendable state (presence, caches, rate-limit windows,
tickets, capture's heard reports). Yet a live Round depended on it in three
ways:

- Every Round read and command, the check-in and the Round's media entry
  spend the member's budget in the shared Redis limiter, which fails closed.
  With Redis gone, no member could read or act in a live Round.
- No Redis command had a deadline. A Redis that is connected but answers
  nothing hung every request that touched it.
- Web's readiness waited on Redis, and Fly's proxy routes only to a ready
  machine. On single-machine staging a Redis outage was therefore a web
  outage for every member, and for the capture worker, which posts to web's
  public URL.

**The capture worker** (and the recording and broadcast workers). A capture
worker that dies holds its sessions until its lease runs out (15 s), then a
new worker takes them over. A speech that started or ended in between was
never captured, and finalization closed it `never-sealed` or `coverage-gap`,
`unattributed`: it read as a silent seat. Past 5% of the Round's speech the
panel ruled `transcript-incomplete`, with no outcome and no refund, and the
receipt said only "Transcript incomplete" (ISSUE-1566).

## Decision

### Redis: never on a live Round's path (LAUNCH-8.8)

A live Round **continues** untouched through Redis being unreachable,
stalled or emptied. No hold, no notice, no time returned, because nothing
the Round owns was lost.

- **A deadline on every command.** `createRedis` takes the process's
  injected `Waits` (required), and each step of a command, its connect and the
  command itself, is refused after `REDIS_COMMAND_DEADLINE_MS` (3 s), so one
  operation waits at most 6 s. That is well above a loaded Redis's queue: the
  AUTH-3.10 flood of thousands of requests a second is still answered. A
  command past its deadline abandons its connection only if that connection
  has answered nothing since the command was sent: a silent connection may
  still answer the command it lost into a later one, so the next command
  dials afresh. A busy connection that is still answering keeps its other
  commands. With the Round budget's short-circuit below, a Round request pays
  the deadline at most once per outage.
- **The Round's own budget survives.** Every route composed by
  `composeRoundMemberDependencies` (the Round's read, view and command, its
  ballots, analysis and AI-judge trial, and the attendance check-in) and the
  Round's media entry spend `app.roundLimiter`:
  the shared limiter while it answers, else the same rule counted in this web
  process (`createProcessLimiter`, at most 10,000 windows). It is never
  unlimited, and a rule neither can count is refused. Once the shared limiter
  fails, requests answer from the process at once, never waiting on Redis,
  while one shared consume at a time probes it in the background; three
  answers in a row end the outage. With N web processes a member's budget is
  N times the rule while Redis is down. `round.budget.degraded` and
  `round.budget.restored` say each change once. Auth, mail and every other limited route keep the shared
  limiter and still fail closed (ADR 0025).
- **Web stays ready.** Readiness is not draining, start-up settled, and
  PostgreSQL answering. Redis is still asked, so its failure is reported
  (`redis.command.failed`), but never awaited: it neither decides nor slows
  the answer. A release with a wrong `REDIS_URL` therefore passes readiness;
  the release's sign-in check is what catches it (production runbook, step
  14). Realtime's readiness still
  waits on Redis: realtime cannot redeem a connect ticket without it, and
  pages read the Round every 5 s while their socket is down.
- **What is rebuilt, and how fast.** Each writer rebuilds its own keys:
  rate-limit windows start empty at once; capture's heard report within
  10 s (it reports again every 10 s); presence within 20 s (each socket's
  refresh); a realtime ticket on the next connect; audience observation
  caches on the owner's next pass (100 ms to 2 s); audience counts from zero.
- **What waits for Redis.** A new realtime socket (the page polls
  meanwhile). A speech's start gate does not wait for capture's heard report;
  its own 1.5 s bound applies. A Round held for a LiveKit incident resumes
  only once capture is heard again, so a LiveKit failure and a Redis outage
  together past 90 s end the Round as the platform's (the rule of ADR 0110).
  Operator nonces are lost with the keys, which reopens the 30 s signature
  window for a replay (ISSUE-1611).

### The capture worker: the Round runs on, and the platform owns what it lost (LAUNCH-8.9)

The capture worker's death never holds a Round. Debaters are still heard
live through LiveKit, and holding would stop a speech the judges are hearing.
Instead the platform owns the transcript it lost.

- **Capture lapses.** Web's signed lease claim records each span in which no
  worker held a media session, in `media_capture_lapses`: from the previous
  worker's last claim, renewal or graceful release while its lease was live
  (`media_worker_leases.renewed_at`, the last
  instant it is known to have held the session, not its lease's run-out 10 to
  15 s later), or the session's start when none was ever held, to the claim
  that ended it. Only a claim that changes the epoch (a first claim or a
  takeover) ends a lapse. A worker that reinstates its own epoch after expiry
  rode through holding its frames (ADR 0094), so its own coverage, never its
  lease, says what it heard. At freeze, a lease that has run out is a lapse
  open from its last renewal until the freeze, and a session no worker ever
  held is one open from its start. The database's clock decides. A worker
  alive in the seconds after its last renewal was capturing, so a gap there
  is only speech with no frames, such as a muted microphone.
- **Attribution.** At freeze, the capture rule splits every gap at those
  lapses (`splitAtLapses`; a sliver under 20 ms takes its longer neighbour's
  side). The part inside a lapse is a `platform` gap, whatever the seat did.
  Transcript and ballot readers see gaps whole. The rest keeps its old attribution: `platform` for lost
  frames or a takeover, `unattributed` otherwise. Platform loss is the sum of
  platform gaps.
- **Ruling.** The limit is unchanged (5% of the Round's speech, ADR 0110).
  Platform loss over it ends the Round as the platform's,
  `capture_shortfall`: completed, no outcome, no rating, refunded. Within it,
  the AI judge rules on the transcript with the gaps stated, unless all
  unheard speech, silence included, is over 5%: then `transcript-incomplete`
  with no outcome. A human-judged Round still reaches its ruling, since the
  judges listened live.
- **Members are told why.** The receipt names the reason: Daisy lost
  contact for too long (`recovery_bound`), Daisy lost too much of the
  transcript (`capture_shortfall`, no charge), or too much speech went
  unheard for the AI judge to rule.

The **recording worker** builds a finished Round's Recording from the Egress
hold after the Round. Its death loses nothing live, and the build is retried
under its job lease. The **broadcast worker**'s death stalls the public
stream until a slot takes its 30 s lease over and releases the held
segments. Neither touches the Round or its ruling. The floor guard runs in
the capture supervisor (ADR 0943). While it is down, web still governs the
floor; only a web outage at the same time would leave microphones open.

## Consequences

- One forward migration, `capture_lapses_are_the_platforms` (restamped
  `20261201010559` after it merged chained beside #974's, on main's head with
  its SQL unchanged): the table
  `media_capture_lapses` (session id, two instants), erased with its session,
  and the column `media_worker_leases.renewed_at`. A lease live at the
  migration reads it as the migration's instant until its next renewal, 5 s
  at most; the capture worker restarts in the same release anyway.
  Each Round gets one short lapse from its session's start to the first
  claim. It lies before the first speech, so it attributes nothing.
- One more read at freeze: the lapses of the Round's sessions.
- CI proves Redis severed, stalled and emptied mid-speech, and the capture
  worker killed mid-speech, in Isolated Room Launch
  (`apps/web/e2e/service-outage.e2e.ts`), and the attribution with real
  PostgreSQL (`packages/db/integration/capture-coverage.integration.ts`).
- The owner drills both on staging: `bun drill:staging media-worker` stops
  the capture machine, and `bun drill:staging redis` watches web while the
  owner empties staging's Upstash Redis
  ([failure drills](../operations/failure-drills.md)). Upstash cannot be
  stopped without changing a secret, so an unreachable or stalled Redis is
  proven in CI only.
- Every bound stays provisional until the owner's drills record it.
