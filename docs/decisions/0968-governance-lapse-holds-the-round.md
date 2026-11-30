# 0968: A lapse of web's governance holds the Round

Status: accepted (mission LAUNCH-8, ISSUE-1309; slice failure-drills, tasks
LAUNCH-8.1 to LAUNCH-8.7). The rule and its bounds are decisions recorded on
the owner's behalf in the plan (Plans/failure-drills). Amends "Return" in
[ADR 0943](0943-web-outage-closes-every-microphone.md), which said the
Round's competitive state is never touched, and the causes in
[ADR 0110](0110-disposable-vendor-room.md).

## Context

Only web moves a Round: the maintenance tick, the recovery tick and the floor
timers all run in web, and every command goes through it. A speech's end is an
absolute instant (`segmentDueAtMs`). So while web is down, or up but unable to
reach PostgreSQL, nothing is written, yet the speech's time keeps running out.
ADR 0943 closes every microphone within 11 s. The first step after web returns
then ran `advanceRoundClock` across the outage, closing each overdue speech at
its own past end and opening the next one there. A 60 s outage cost the
speaker about 60 s, 50 of them with the microphone closed, and a 5-minute
outage could play whole speeches nobody heard. No time came back: returned
airtime and clock stops existed only for a platform incident, and the only
causes were LiveKit's. The silence also counted as unattributed unheard
speech, not the platform's, so an AI-judged Round could end with no outcome
and no refund. Every single-machine web deploy over 5 s did this to every live
Round on staging.

ADR 0943's governance already measures exactly this: one instant on the
database clock, renewed every second by every live web process, that runs out
only when no web process can renew it. That happens when web is gone, or when
web cannot reach the database.

## Decision

### A lapse is a platform incident (LAUNCH-8.1)

A lapse of governance holds every Round that was running through it, as a
platform incident with the cause `control_unreachable`. It is the same
incident as ADR 0110's, with the same notice, hold, countdown, returned time,
bound and refund. It is not a new pause.

- **Facts.** A renewal that finds governance already run out records the
  lapse it ends as a row of `media_floor_lapses`: `lapsed_from` (the instant
  governance ran out) and `lapsed_to` (the renewal). It keeps every one,
  because a Round need not be stepped between two close lapses (web back for
  a few seconds while its tick backs off) and must be held through both. The
  renewal that records a lapse drops those older than a day, longer than any
  Round. Hydration reads governance under the Round lock as
  `HydratedRound.control`: every lapse since the launch, oldest first. If
  governance has run out by the database's own clock at that read, the last
  lapse is open (`to` null). So no caller compares an instant with its own
  clock, and a web host's clock skew cannot show or hide a hold. A lapse that
  began before the launch was never this Round's, and neither was governance
  that ran out before it (a deployment without media). Each lapse after the
  Round's last finished hold carries the speakers' last audio confirmed
  before that lapse began, never audio capture confirmed after it.
- **Rule.** `controlHold` (`packages/debate-engine/src/round-control-hold.ts`)
  is pure, and the runtime applies it before every event, read-only
  positions included. It takes the lapses in order. A lapse that a finished
  hold spans, or one older than the hold now in force, is over. A running
  Round not yet held through a lapse catches its clock up to the lapse
  instant and pauses there. Its resume point is the speaker's last confirmed
  audio before the lapse. It is never earlier than the speech's start, never
  earlier than its last resume (that time was returned already), and never
  later than the pause, for every incident cause.
- **Why it cannot be skipped.** Every Round-locked step reads governance in
  its own transaction. A step during the lapse finds it open. A step after
  the return finds the recorded span. So no step, in any web process,
  whether or not a renewal has run first, can move a Round's clock across a
  lapse without holding it there first. The exception is that a step can
  run its own read's duration (milliseconds) past a lapse that begins after
  that read; the next step holds the Round from the lapse instant.

### Return (LAUNCH-8.2)

The control hold is the clock's own. Once the lapse is recorded as ended, the
next step begins the countdown at the instant web governed again (`lapsed_to`).
After `resumeCountdownMs` (5 s) the speech gets back the time from its resume
point. If web governed again only after the recovery bound (90 s from the
lapse), the Round instead ends at that instant as the platform's:
`recovery_bound`, refunded, with no outcome and no rating. The recovery
pass's decision leaves a control hold alone. It also gains one fact, whether
web governs now, and no countdown of any cause begins while web does not.

A second failure during any countdown holds the same incident again, from
the same instants, under the cause that failed now. The checkpoint's cause
decides which rule resumes the Round and what members are told, so a LiveKit
failure during a control hold's countdown is resumed only by the LiveKit
rules, never by the clock. `round_incidents.cause` keeps the cause the
incident opened with, and that is what the incident rate counts. A lapse that
ended before a countdown began is already over, since every countdown begins
only while web governs.

### What a member sees

While web is gone, the page shows "Reconnecting to the round" and the media
stays connected until the floor guard closes publishing. Once web is back,
the page reads the held Round. During the 5 s countdown it shows "Daisy lost
contact with this Round. The clock stopped, and your time is safe.", and the
speech's clock comes back with the time returned. A member who reaches the
Round only after the countdown sees just the restored clock.

### Realtime

Realtime carries delivery only. It holds a SELECT-only role and moves no
Round, so its death needs no rule: pages read the Round every 5 s while the
socket is down and re-read on reconnect. Attendance reads the span as
`realtime_stale`.

## Consequences

- A single-machine web deploy that leaves web ungoverned for over 5 s now
  holds every live Round rather than running its clock on. A deploy that
  takes 90 s or more ends them as the platform's.
- Two more reads per Round-locked step (the governance row and the lapses
  since the launch, an indexed range). The confirmed audio is read only for
  a lapse the Round has not yet been held through.
- `round_incidents.cause` admits `control_unreachable`, so the incident rate
  (`bun incident:rate`) counts Daisy's own outages beside LiveKit's.
- CI proves the database case with real PostgreSQL behind a fault proxy
  (`apps/web/integration/round-control-outage.integration.ts`), and web and
  realtime crashes in the Isolated Room Launch harness
  (`apps/web/e2e/service-outage.e2e.ts`). The owner drills each on staging
  (`bun drill:staging`, [failure drills](../operations/failure-drills.md)).

### What it does not cover

- A Round launched while governance had already run out is never held by
  that lapse. Only a web that is up but not renewing can launch one.
- Redis and the media worker: their failure modes are LAUNCH-8.8 and
  LAUNCH-8.9.
- Every bound stays provisional (ADR 0110) until the owner's drills record
  them on staging.
