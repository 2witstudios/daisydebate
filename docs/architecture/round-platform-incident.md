# Round platform incident

A platform incident is the server seeing Daisy's platform fail during a Round:
its media platform, or its own servers no longer governing the Round. The Round's clock holds, everyone is told why, and the Round resumes or
ends by itself. No player can cause, hold or end one. It is not a pause request.
The decision is [ADR 0110](../decisions/0110-disposable-vendor-room.md), and
[ADR 0968](../decisions/0968-governance-lapse-holds-the-round.md) for Daisy's
own servers.

## State

`rounds.runtime_state.incident` is one state: `none`, `paused` (since, cause,
resume point) or `resuming` (the same, and the instant the countdown ends).

The transitions are a table in `packages/debate-engine/src/round-incident.ts`:
every event is defined from every phase, and one that means nothing there changes
nothing. `advanceRoundClock` obeys the state, so every caller and the browser's
own engine do too. The clock itself applies the resume at the countdown's own end,
so a late tick cannot shorten or lengthen anything.

## Time

A speech's end has one rule: `segmentDueAtMs` in `@daisy/protocol`, and in SQL the
generated column `round_segments.due_at`. A row keeps its rule's `duration_ms`,
which hydration requires, and gains `returned_ms`. PostgreSQL refuses
`timestamptz + interval` in a generated column because it is only stable, so
`due_at` reads the small immutable function `round_segment_due_at`. Adding whole
milliseconds does not depend on the time zone.

Closed segment rows and strike rows are immutable, so a countdown, a strike window
and prep cannot take returned time. A finished incident's span stays in
`runtime_state.clock_stops`, and those waits read their deadlines through
`dueAfterStops` and `runningMs`. Attendance reads the same spans as not healthy.

## Detection

A recovery pass hands what it read of the vendor to `observeIncident`
(`apps/web/src/features/round-incidents/observe.ts`). A pure decision
(`round-incident-decision.ts`) reads it under the Round lock:

| Evidence                                                                                                                                                                                  | Means                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| A rotation newer than the last this feature took up, not a seat's revocation: media publishes it in `media_room_rotations`, this feature records its progress in `round_incident_watches` | Pause, `room_retired`       |
| The vendor unreachable past a short bound                                                                                                                                                 | Pause, `vendor_unreachable` |
| The platform back, every seat back and capture reporting the speaker's track, or the grace over                                                                                           | Begin the countdown         |
| The recovery bound passed with the platform still down                                                                                                                                    | End the Round               |

A held speaker's microphone stays open through the hold, so capture can confirm it on the
new room before the countdown; no microphone opens for a resume countdown beyond the holder's, and only
speech inside a reopened interval is credited. The opponent can hear the holder during the
hold, with the clock stopped. A resume already due settles before a new failure is decided.

### Daisy's own servers (`control_unreachable`)

Nothing moves a Round while no web process governs it: web is gone, or it
cannot reach PostgreSQL (ADR 0943's governance lapsed). So the Round is held
from the lapse instant. A renewal that finds governance run out records the
lapse it ends in `media_floor_lapses`. It keeps every one, since a Round need
not be stepped between two close lapses. Hydration reads the lapses under the
Round lock (`HydratedRound.control`), the last open while governance is run
out by the database's own clock. Each lapse carries the speakers' last audio
confirmed before it began. `controlHold`
(`packages/debate-engine/src/round-control-hold.ts`) takes them in order
before every event, and skips any that a finished hold spans or that are
older than the hold in force. The hold is the clock's own. It counts down
from the instant web governed again, or ends the Round as the platform's at
that instant if that was at least `recoveryBoundMs` after the lapse. The
recovery pass's decision leaves it alone, and no countdown of any cause
begins while web does not govern.

A second failure during any countdown holds the same incident under the cause
that failed now in the checkpoint, so that failure's rule owns the resume and
the notice; `round_incidents.cause` keeps the cause it opened with. A held speech never
resumes from before its last resume. The proofs and the owner's drills are in
[failure drills](../operations/failure-drills.md).

A healthy pass takes no Round lock. A planned drain produces none of this. One
person's network loss cannot either, because capture and the other seat remain.

## What it touches

- **Speaking.** The interval closes at the resume point and a new one opens at the
  countdown's end, so the outage is not expected capture. The resume point is
  the end of the holder's last `transcript_observations.observed_until`, or
  `credited_until` for a bot seat.
- **Commands.** Every Round command and strike is refused while held, and a
  moderator's restriction does not forfeit: attendance decides that seat later.
- **Attendance.** Adjudication holds while an incident is open, because its rows
  are immutable. Afterwards the span is not healthy time.
- **Capture.** A vendor room lost inside an incident's span is excused. One outside
  it still reads as `session-interrupted`.
- **Bots.** The job stops at the hold and publishes the rest of the same answer,
  with no new model call. The publisher reads the segment's end at each publish,
  since a resumed speech ends later.
- **Charging.** A Round the platform ended refunds what it counted, once, on its
  own path, even after a served call.

## A gap that survives

The freeze measures two things on `round_transcript_freezes`, over played speaking time: all
speech nobody heard (`unheard_ms`), and the speech the platform lost (`capture_gap_ms`, the
sum of `capture_gaps`). A stream lost state, or was taken over by a new worker: its gaps are
the platform's. So is every part of a gap inside a capture lapse, a span in which no capture
worker held the session (`media_capture_lapses`, ADR 0973): speech owed while capture was
dead was lost by the platform. Any other coverage gap can be a silent seat, so it is unheard
but never stated as the platform's fault.

An AI judge rules unless unheard speech passes `maxUnheardShare`, with each platform gap in
its prompt in plain words. A shortfall nobody measured cannot be proven small. Past the
limit, an AI-only Round ends as `platform_ending = capture_shortfall`, and refunds only if the platform's own loss is past that limit too, in the transaction that completes the Round once attendance has settled. The alert follows that commit, once. Otherwise it takes the
transcript-incomplete path: not blamed on the platform and no refund, but the Round ends with no outcome and no rating, as a silent seat always could. A platform loss under the limit that silence tips over takes that same path. One exception: silence inside a stream taken over mid-speech counts as the platform's, because gaps carry no capture epoch (ISSUE-1317). A human judge heard
the Round live and still rules.

## Rate and alert

The opening transaction's caller logs `round.incident.opened` and reports once
through the scrubbed error tracker, which is the operator alert. `bun incident:rate
[days]` prints incidents per 1,000 Round-hours from `round_incidents`, and capture
coverage from the freezes. `round_incidents` holds Round ids and instants, no
personal data.

## Provisional

Every value in `roundIncidentPolicy` is provisional. Local kill drills with nodes
staying dead held under them; no drill has run on staging or reached the recovery bound.
A control hold reaches the recovery bound in CI (a database severed past it); the owner's
staging drills are LAUNCH-8.h1 to LAUNCH-8.h3.

## Known limits

- A bot seat's audio sent into a dead room gets its airtime back but is not said again, so
  it is lost from the room and the transcript (ISSUE-1304).
- A speech that reaches its due instant before the outage is detected closes
  normally. Its lost audio stays a capture gap, not returned airtime.
- With several speakers, as in cross-examination, the resume point is the latest
  confirmed audio of any of them.
