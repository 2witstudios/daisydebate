# 0943: A web outage closes every microphone within 11 s

Status: accepted (mission LAUNCH-7, ISSUE-1311; slice mic-outage-safety,
tasks LAUNCH-7.1 to LAUNCH-7.6). "Return" is amended by
[ADR 0968](0968-governance-lapse-holds-the-round.md): a lapse now holds the
Round's clock as a platform incident. The bound is DEC-534, recorded on the
owner's behalf. Amends §3 and §4 of
[ADR 0053](0053-live-video-self-hosted-livekit.md) and builds on
[ADR 0937](0937-floor-requests.md) (floor requests) and
[ADR 0939](0939-interjections-one-floor-request-feature.md) (interjections),
whose grants it bounds without changing how they are planned.

## Context

Only web writes microphone grants. The reconcile pass, the 500 ms recovery
tick and the floor timers all run in web, and web alone holds LiveKit's API
key and secret. LiveKit has no grant lifetime: a participant's permission
stays as last written until something writes it again, and a join token's
60 s TTL gates only the connection (ADR 0053 §4). So with web down, an open
microphone stays open for as long as the member stays connected. Capture
stops with web too, since every capture call goes through the signed web
path, so that microphone is heard by the room and recorded nowhere. Some
members are 13 to 17.

The browser publishes only on LiveKit's permission (ADR 0937), so whatever
closes the permission also stops an honest browser. LiveKit's room service
authorizes a participant list and a permission update by a token carrying
`roomAdmin` for exactly that room, and `livekit-server-sdk` sends a
pre-signed token as given. A process can therefore close one room's
microphones without holding LiveKit's secret.

## Decision

### Floor governance (LAUNCH-7.1)

Web states that it is moving the floors by renewing one instant,
`media_floor_governance.governed_until`, to 5 s past the database clock,
every second, from every live web process with media configured. The
statement never moves the instant back, so governance lapses only when no
web process has renewed it for 5 s. It runs on the control lane, beside the
health checks, so a competitive burst cannot starve it. It is its own loop
in round-media's work (`startFloorGovernance`), not part of the recovery
tick, whose idle backoff reaches 10 s.

The table has one row, no identifiers and no personal data. Web may write
it; the media worker's role may only read it.

### The floor guard (LAUNCH-7.3)

The media worker, a separate deployment, runs a floor guard beside capture
discovery. Each second it reads, in one statement under its SELECT-only role,
the database clock, governance and every media session not yet ended (a
post-round call included). It decides with a pure step
(`floorGuardStep` in `apps/media-worker/src/floor-guard.ts`):

- Governance lapses at the instant the read implies, carried onto the
  worker's monotonic clock from before the read was sent, so the estimate is
  early, never late. A read that fails keeps the last estimate, which counts
  down: an unreachable database is no governance.
- While governance lasts, it asks web for each room's credential (below) and
  closes nothing.
- Once it lapses, every pass lists each guarded room and takes publishing
  away from every participant who may publish: microphone and camera both
  (DEC-536, amending DEC-534). The write never names a source, so it can
  never grant back a camera web took away after the guard read the room, as
  a private phase under a Broadcast does (ADR 0099). Subscription and hiding
  are written as read, and nothing is ever opened. It closes again on every
  pass of the lapse, since a participant can rejoin on a token LiveKit
  refreshed before the close.
- A pass ends only once its closes have settled, every node's write
  included, so no duplicate write is in flight when it later tells web of the
  close. Credential requests run apart from the pass, one at a time per room,
  so a slow answer from web never delays the next read.

A room it holds no usable credential for (a session created in the last
second before the outage) is logged as uncovered, never skipped silently.

### The guard credential (LAUNCH-7.2)

`POST /api/internal/media/:roundId/guard`, signed with the existing worker
HMAC under its own route and service id (`media-floor-guard:<guardId>`),
answers one session's current vendor room, every node's server API and a
token with `roomAdmin` for that room alone, for 10 minutes. It refuses an
ended session, a session of another Round, and anything a capture signature
signs. A capture route never accepts the guard's signature, and the guard's
route never accepts capture's. The guard asks again with 5 minutes left,
treats the credential as ending 30 s early, and asks for at most 16 a pass.
A room that moves (ADR 0110) drops its credential. No LiveKit secret reaches
the worker, and no staging or production secret changes.

### Return (LAUNCH-7.4)

Once governance is back, the guard tells web of each room it closed, on that
room's next credential request (`closed: true`). Web then asks for that
Round's floor (ADR 0937), off the request's path, and its next pass plans
from the checkpoint and LiveKit's own listing, so it reopens exactly what
the engine grants. The guard reports only after its closes have settled and
only while web governs, so no close lands after the pass that reopened the
floor. The Round's competitive state is never touched: it resumes or ends by
its own rules.

### One writer opens: web, only while it governs

Web holds its governance on its own clock too (`createFloorGovernance` in
round-media): each successful renewal governs for the 5 s lapse from before
it was sent, so this view ends no later than the database's. Web opens only
with at least one write deadline of it left (`FLOOR_OPEN_MARGIN_MS`), checked
when a pass plans and again under the Round lock just before the write, so no
open it sends lands after the guard could see a lapse. Otherwise web opens no
publishing anywhere: a pass makes its closes as ever and holds back every
change that adds a source, and the 2 s heartbeat or the guard's report opens
it once web governs again; a join token publishes nothing. Each renewal has
its own 1 s deadline, so one stuck renewal never holds back the next. So a web that is up but cannot
renew never fights the guard: the guard closes and the floor stays closed
until web governs again and the guard's report asks for it.

The other side of the same fault is a guard that cannot read the database
while web can. It does not take that as web's lapse on its own word: on
every pass without a read it asks web, through one room's credential
request (each room in turn, and a room web refuses is dropped), and web's answer says how long it still governs by its own
renewals (`governedForMs`). That extends the guard's estimate and never
shortens it. A web that answers keeps every floor open; a web that does not
answer, or answers zero, lets the estimate run out and the guard close, as
the outage it most likely is.

### The bound (DEC-534)

Every microphone grant closes within **11 s** of web's last renewal while
LiveKit answers: the 5 s lapse, the guard's 1 s cadence, its 1 s read, then
one participant list and one batch of closes at 2 s each
(`FLOOR_OUTAGE_BOUND_MS` in `@daisy/protocol/floor-guard`, the one place the
numbers live). The 5 s lapse is the one product value. It tolerates four
missed renewals; a web deploy or restart longer than 5 s closes microphones
mid-Round, and web's return reopens what the engine grants. That is the
outage this decision exists for.

### What it does not cover

- A total LiveKit API outage: ADR 0053's statement stands, and the guard
  logs each close it could not make.
- The media worker down as well as web: there is then no guard. Redundancy
  for each single machine is ISSUE-1309 (LAUNCH-8).
- A guard that can reach neither the database nor web while web is in fact
  governing (a double fault of the worker's own connections) closes every
  floor each second, and web, still governing, reopens it on its 2 s
  heartbeat. The speaker's publishing flickers until the guard reaches the
  database or web again. That is the accepted side of an outage the guard
  cannot tell apart from web's own: it never leaves a floor open longer than
  one heartbeat.
- More than 1,024 live media sessions at once: the guard's read takes the
  oldest 1,024, and the rest are unguarded. That is far above any machine's
  Rounds (the concurrent target is 50).
- A web process that never runs its round-media work (no renewals) opens no
  publishing at all, by the same rule.
- The stacked worst case of the margin: the guard's estimate can run early by
  its read's (or credential call's) outbound latency, so an open web sends
  inside the margin can land just after the guard has listed the room. That
  open is closed on the guard's next lapsed pass, past 11 s only when the read
  and LiveKit are both at their deadlines.
- A join token minted with publishing just before web stops governing still
  admits whoever connects with it. A connection made after the guard's lapse
  is closed on the guard's next pass, so the bound assumes a token is used as
  it is issued, within a second or two.
- A participant's subscription or hiding that web changes between the
  guard's read and its write is written back as read. Only web changes them
  (a leave, a bench judge's turn), and only while web governs, so the window
  is a web that is up but not renewing. LiveKit has no conditional update to
  close it.

### Telemetry

The worker logs `media.floor.lapsed` (how late, rooms guarded, rooms
uncovered), `media.floor.closed` (per room, microphones closed),
`media.floor.close_failed`, `media.floor.credential_failed` and
`media.floor.restored` (how long the lapse lasted). Web logs
`round.media.governance_failed` for a renewal that failed and
`round.media.floor_resumed` when the guard reports a close. A resumed floor
moves as the mover `guard`, which floor latency does not count.

## Consequences

- One small write per web process per second, and one read per second from
  the worker. Credential requests are a few per session every five minutes.
- A `roomAdmin` token can do more than close: LiveKit lets it update or
  remove any participant in its room. The guard's code only ever closes. What
  holding `MEDIA_WORKER_SECRET` newly yields is at most 10 minutes of
  administration of each live room, against LiveKit's whole API for whoever
  holds its secret; that secret stays in web alone.
- The guard is a second, close-only writer of LiveKit permissions outside
  web's vendor-mutation journal. Web's passes already plan from LiveKit's
  listing, so a guard close is observed state, not a contradiction.
- CI proves the close and its scoping with real LiveKit and PostgreSQL
  (`apps/web/integration/floor-guard.integration.ts`) and the guard's pass on
  injected time (`apps/media-worker/src/floor-guard-run.test.ts`). A staging
  outage drill is LAUNCH-8's, with the owner.
