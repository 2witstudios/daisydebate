# 0937: Floor requests: grants reach LiveKit on commit and at their instant

Status: accepted (epic "Interjections and a fast floor", slice floor-fast-path,
tasks FAST-1 to FAST-7). The epic owner accepted the replan and its builder
decisions DEC-516 to DEC-520 on the Delivery channel on 2026-11-29. The five
DECs stay open in Pending decisions until the owner confirms them there.
Amends §3 of [ADR 0053](0053-live-video-self-hosted-livekit.md): passes are
now asked for by commits and by timers, not only by browser reads and a
500 ms tick.

## Context

Who may speak was already a pure function of the checkpoint and the instant
(`seatGrants` over `mediaRuntime(state).tick(now)`). Only delivery was slow.
Nothing told LiveKit when a commit moved the floor. A pass started from a
browser read or from the recovery tick, and the tick is paced to 500 ms. A
claim then waited out the 500 ms minimum since the last pass and any live
lease. A clock instant, such as a point's end or a speech's end, was found
only on the tick after it was due. A pass sent its writes one at a time, each
with its own Round-locked begin and settle, and it read the room before
listing its participants.

Measured in CI, a commit took up to 1.05–1.46 s to reach LiveKit's
permission. The budgets are a press within p95 400 ms (p99 800 ms) and a clock
instant within p95 250 ms (p99 600 ms) of when it is due, on staging at 50
live Rounds.

## Decision

### A floor request, under the lease (DEC-516)

`requestMediaFloor(roundId, at?)` bumps the reconcile request version and
stamps `media_sessions.floor_requested_at` in one transaction, after the
change it serves has committed. A claim skips the minimum interval whenever
`floor_requested_at ≥ reconcile_started_at`, meaning no pass has started
since the floor moved (`reconcileClaim`, pure).

It never skips the lease. The lease and the vendor-mutation journal stay the
safety model ([ADR 0110](0110-disposable-vendor-room.md)): one owner writes a
room at a time, and every write is journaled before it is sent. A pass
already running re-reads the checkpoint before it opens anything. The
session's one polling loop claims as that pass ends when it runs in this
process, and within 25 ms of its release when another process holds it.

### One runtime per process (FAST-11, DEC-551)

Each web process composes one round media runtime (`roundMediaOf`). The
media and capture routes, Round commands, the floor guard's resumes, and the
process's recovery tick and floor instants all share it. A session therefore
has one polling loop per process, and every waiter on it is served by the
same passes. A claim that meets a lease held by a pass in this runtime waits
until that pass's finish frees it, asking the store nothing meanwhile. The
wait still ends at an admission's bound or abort, and after 1 s it asks the
store again, so a stalled pass holds no waiter. A pass that serves a
commit's, an instant's or the floor guard's floor request is logged with
that request's mover, whoever's loop claimed it (DEC-552).

The runtimes used to be composed per caller: the routes, capture and process
work each had one. A floor instant or a tick then ran its pass in one runtime
while browser reads, commits and capture holds polled a Round-locked claim
every 25 ms from the others. With the instant timers on, Launch shard 4's
claims held their database lane twice as long in sum: 30.7 s against
13.8–16.5 s with the timers off. That load is ambient to every request,
Round start included (FAST-11).

Browser reads never stamp a floor request, so their pacing is unchanged.

### On commit (FAST-1, DEC-520)

`createRoundRuntimeOperations` takes a named effect, `floorMoved(roundId)`.
The committing process calls it after every accepted command (not a replay).
The command does not wait for it, and it never fails the command: a failure
logs `round.media.floor_request_failed`, and the tick still moves that floor.
The pass decides whether any grant changed. Naming the command types that
move the floor would re-derive the engine outside it.

### Order (FAST-2, DEC-517)

Order comes from the one lease holder. Every write is checked under the Round
lock against the freshest checkpoint before it is sent:

- an open as before;
- a close through `closeContradicted`, which refuses a close that takes away
  what the fresh checkpoint grants, because that close was planned from an
  older floor.

A refused write ends the pass unclean, and the pass that follows plans
afresh. No version column is needed.

### At the instant (FAST-3, DEC-518)

One engine function, `nextFloorInstant(clock, nowMs)` in
`@daisy/debate-engine/floor-instants`, gives the first floor boundary after
now. It reads the clock as time alone has moved it: an open speech past its
end has ended then, and prep past its budget has ended then. The checkpoint
is read only through `floorClockFrom`. The tick's SQL row returns facts, and
the store takes the clock builder as an injected rule. A rename of the
point-of-information state is therefore a one-place change.

After each read, the recovery worker arms one timer per live Round at its
next instant (`createFloorTimers`, on injected `Waits`). It is timed from the
read's database clock less the read's own duration, so it can be early but
never late. Each read re-arms the timers.

When a timer fires it calls `requestMediaFloor(roundId, at)`. A request
before `at` by database time stamps nothing and re-arms for what is left, so
no grant opens early. A request that a pass has already served since `at`
stamps nothing either, so several web instances do not double the passes.

The browser's refresh deadline (`nextMediaRefreshAt`) answers a different
question: when to ask for a fresh view. A boundary that has already passed
means "read now" for a stale view, so it reads the same boundaries without
settling them. The microphone never waits for it.

The 500 ms tick stays the backstop. It asks for the floor for a Round whose
floor moved or whose last pass failed.

No `rounds.next_floor_at` is stored. It would go stale when time alone ends
an open speech with no commit, it would need a migration and a backfill, and
it would be a second stored copy of what the checkpoint already implies.

### A shorter pass (FAST-4, DEC-519)

- The closes are one batch and the opens a second: `beginMediaMutations`
  journals and authorizes each batch in one Round-locked transaction, the
  writes go to LiveKit concurrently with the 2 s deadline each, and
  `settleMediaMutations` settles the answered ones in one transaction.
- A write still unanswered stays pending, the session is marked unsafe as
  before, and a late answer settles it on its own.
- A single write is a batch of one.
- The room read and the participant list run concurrently.
- A pass reads its snapshot once (FAST-7, DEC-553). The participant list
  maps onto that snapshot: a participant connects only with a token signed
  under an earlier lease, so its binding is already in it. Its closes and its
  opens are planned from it too, since a close changes no checkpoint. Every
  close and open is still checked under the Round lock against the freshest
  checkpoint (FAST-2). Only a start gate the pass committed, or a room it
  created, reads afresh. At n=10 in the Floor load workflow, the snapshot
  read was the competitive lane's largest hold (about 10,000 a cell at
  22–30 ms each), and a speech's end read it three times before the next
  speaker's open.
- The closing cleanup reads only `unsafe_at` and whether a write is unsettled
  (`mediaSessionUncertain`), not a locked snapshot. In CI, a pass's time was
  almost all its transactions (about 300–700 ms, against 5–10 ms in
  LiveKit), and the next press waits for that tail.
- The participants are still listed on every pass, because LiveKit's list is
  the only witness of who is connected and what each holds.

### Failure (FAST-5)

A batch not acknowledged ends the pass unclean, and an unclean finish stamps
`floor_requested_at`, so the next claim is not held by the interval. The next
tick (within 500 ms) asks for that Round's floor. Closes always settle
before any open begins, and an open is refused while a stale microphone
remains.

### Browser (FAST-6)

- A pressed control shows its own pending words at once, such as "Ending
  speech…", and stays disabled.
- A seat that the Round view says holds the floor now, without LiveKit's
  permission yet, reads "Opening mic…".
- The browser still publishes only on LiveKit's permission.

### Measurement (FAST-7)

`round.media.floor_moved` names the movers `command` and `instant`. A pass
serving a floor request is due at that request's instant (the commit or the
boundary) when it is later than the clock's own.

CI's Isolated Room Launch journey asserts that every press reaches LiveKit's
permission inside 1 s, including presses made while a full pass holds the
session, and that a point's automatic end lands inside 1 s of its instant. It
reports p50, p95 and p99 for each case. The staging budgets are read from
`floor_moved` with the floor driver at 50 live Rounds after merge.

## Consequences

- One extra transaction per accepted command (the floor request) and one
  pass when the floor moved. A burst coalesces into the session's one polling
  loop, so at most one pass runs and one is queued per Round.
- A press during a full pass waits for that pass. The pass is now shorter
  (batched writes and concurrent reads), and the binding condition is that
  this case stays inside budget. If it does not, the pass is shortened
  further; the guarantees are not loosened.
- Commit and timer passes are not held to the tick's four passes at a time.
  Like browser reads, they are bounded by the competitive lane, which queues
  a burst and refuses only past its queue. Many Rounds sharing an instant, as
  a tournament started all at once can, therefore queue on the lane rather
  than wait for a tick. A refused floor pass falls back to the tick. The
  staging run at 50 live Rounds measures this.
- Each web instance arms timers for every live Round. The served check keeps
  duplicates to one extra request transaction per instance, not a pass.
