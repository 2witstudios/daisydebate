# 0939: Interjections: one floor-request feature

Status: accepted (owner instruction of 2026-11-29, decisions DEC-501 to
DEC-512 delegated to the builder and DEC-521 to DEC-523 recorded on its
behalf; slice interjections, tasks INTJ-1 to INTJ-14). Supersedes the
points-of-information section of
[ADR 0936](0936-points-of-information-and-one-prep-state.md) and amends
DEC-98 for bench formats only. Closes ISSUE-1541, ISSUE-1542 and ISSUE-1545,
and supersedes ISSUE-1544. Amended by
[ADR 0950](0950-bots-in-interjections.md): bots take part in points of
information where a Round froze `bot-interjections` on; its sentences that
say bots take no part hold only where that fact is off.

## Context

ADR 0936 built one kind of interjection, points of information. Its state
machine (nobody asking, someone asking, someone holding the floor), its
commands and its clock events were already general. Only its policy was
hard-coded, and it compared sides only. Moot-court bench questions and raised
hands are the same feature: someone without the floor asks for it, a rule
decides who answers, and a yes shares the microphone for a set time while
the clock runs or stops. British Parliamentary needs points from the other
bench, not the other side, and some formats exclude speeches from points.

## Decision

### One frozen policy per kind

A format offers each kind of interjection within Daisy's bounds. A Room turns
each one on or off and chooses its timings inside the offer's bounds. The
rules freeze only the enabled kinds, whole:

```
interaction.interjections: Interjection[]   // at most one per kind
Interjection = {
  kind: 'poi' | 'bench' | 'hand',
  from: 'other-side' | 'other-bench' | 'judges' | 'non-debaters',
  in: 'one-speaker-speeches' | 'speeches' | 'all-segments',
  except: SegmentKey[],
  grant: 'speaker' | 'moderator' | 'auto',
  clock: 'runs' | 'stops',
  maxDurationMs, protectedStartMs, protectedEndMs,
  requestLapseMs,                            // null exactly under auto grant
  requestCooldownMs,
}
```

The three levels match what POI stored:

- **The definition** (`configurable.interaction.interjections`) holds each
  offered kind's structure plus a bound for each timing.
- **The settings** (`interjections`) hold one explicit choice per offered
  kind.
- **The rules** hold the policies.

A forbidden kind and a declined kind are both absent from the rules.

**Validation** (`interjection.ts`, for definitions and rules alike):

- A point is asked by the other side or the other bench, a bench question by
  judges, and a hand by seated judges.
- `other-bench` needs benches, `judges` needs a judge seat, and moderator
  grant needs a moderator seat.
- Only a bench may stop the clock (DEC-523).
- A request lapses exactly when someone must answer it.
- Excluded segments must be declared.
- Timings lie within Daisy's bounds for the kind:

| Kind  | Maximum      | Protected time | Lapse  | Cooldown |
| ----- | ------------ | -------------- | ------ | -------- |
| POI   | 5–30 s       | 0–120 s        | 5–30 s | 0–30 s   |
| Bench | 10 s – 5 min | none           | 5–30 s | 0–30 s   |
| Hand  | 10 s – 2 min | none           | 5–30 s | 0–30 s   |

Ranked play admits no enabled interjection (DEC-509).

**The defaults (DEC-504):**

- **A point:** from the other side, or the other bench where the format has
  benches. It is taken in one-speaker speeches and granted by the speaker.
  It lasts 15 s, with 60 s protected at each end, a 10 s lapse and a 5 s
  cooldown.
- **A bench question:** from judges, in every speech, granted at once. It
  lasts 120 s.
- **A hand:** from seated judges, in every segment, granted by the moderator.
  It lasts 60 s, with a 30 s lapse and a 10 s cooldown.

Every clock runs.

### Benches

A side may name a `bench`. Either every side names one or none does, and a
format with benches has at least two. The four-team preset seats Opening and
Closing Government on the government bench and the two Opposition teams on
the opposition bench.

### One checkpoint state

The checkpoint's `point_of_information` becomes one interjection state and a
list of cooldowns:

```
interjection: { phase: 'none' }
  | { phase: 'requested', requests: [{ participant_id, kind, requested_at }] }
  | { phase: 'speaking', holder_participant_id, kind, granted_at, queue: [...] }
request_cooldowns: [{ participant_id, kind, until }]
```

- **One holder at a time** (DEC-505). Only an auto-granted kind queues; under
  speaker or moderator grant, a request while someone speaks is refused.
- **A total order.** Requests are ordered by database time, then seat order.
- **Hydration refuses:**
  - a request or holder outside a segment its kind covers;
  - a standing request under auto grant;
  - a queue under any other grant;
  - a duplicate seat.

### Five commands, one legality home

The commands are:

- `request_floor { kind }`
- `withdraw_request`
- `grant_floor { requesterParticipantId }`
- `decline_requests`
- `end_interjection`

Each names its segment, and a stale one is a conflict.
`round-command-legality.ts` alone decides each one from the kind's policy:

- **Requester.** The requester must be one the policy names, present, and a
  person: bots and AI judges never ask (DEC-512).
- **Answerer.** Someone must be present to answer. No points are taken
  against a bot speaker.
- **When.** Outside the protected start and end, while nobody holds the floor
  unless the kind queues, once at a time, and with no cooldown running.
- **Grant and decline.** Only the kind's granter grants or declines, and a
  granter declines only the kinds it answers.
- **End.** The holder, the floor's owner or the kind's granter ends the
  interjection.

`roundCommandOptions` offers judges and the moderator their interjection
commands. The auth binding lets a judge's seat send only `request_floor`,
`withdraw_request` and `end_interjection`.

### Time

- **Exact instants.** A request lapses at its lapse or the protected end. A
  speaking interjection ends at `granted_at + maxDurationMs`. Under auto
  grant, the head of the queue takes the floor at that same instant. Each is
  a clock event at its exact instant.
- **Cooldowns** start at a decline, a withdrawal or a lapse. A grant sits the
  other requests down with no cooldown.
- **What ends an interjection early.** A segment close, a platform pause or
  the holder leaving ends it with no cooldown. A seat that leaves takes its
  requests with it.
- **Cooldowns are wall time.** No lapse or maximum spans an incident, because
  the pause ends them. A cooldown simply runs out.

### A stopped clock lives on the speech's row

`clock_stops` holds platform-incident spans, which gap waits read. A stopping
bench question therefore keeps its stop on the speech's own row:

- At the grant, `returned_ms` grows by the policy maximum. The stored
  `due_at` is then always an upper bound for SQL readers, and the clock never
  closes a stopped speech.
- At the end, `returned_ms` is set to the time actually stopped.
- One primitive, `endSpeakingAt`, settles it on every path: the end command,
  the maximum, a segment close, a pause and a leave.
- `liveDueAtMs` gives the due instant as if the clock ran again now. The
  position, which shows the speech's remaining time frozen, and yield's
  refund both read it, so unspent reservation is never refunded as prep.

The floor's next instant (`floorBoundaries`) reads the interjection's end as
`granted_at + maxDurationMs`. That always comes before the reserved speech
end.

### Microphones, cameras and the record

- **The record.** `speakingParticipants`, which drives the speaking
  intervals and the ballot's evidence, stays competitors only. A point's
  holder is a debater, so it enters the record.
- **The microphone.** `microphoneHolders` adds a judge holding a bench
  question or a hand, for media grants only. That judge is heard live and
  unhidden, and their words are not transcribed (DEC-521). The capture
  pipeline refuses judge speech by contract; transcribing a bench is a
  follow-up.
- **DEC-98 amended for bench formats only (DEC-506).** Where the rules freeze
  a bench policy, seated judges publish their camera through every segment
  it covers, and their microphone only while they hold the floor. A judge
  holding a raised hand is seen and heard for as long as they hold it.
  Everywhere else, judges stay hidden and subscribe-only.
- **Rooms.** A judge's live room shows the judge's own controls. A seated
  moderator now enters the round room, where the moderator answers hands.
  Spectators never join LiveKit, so they cannot raise a hand (DEC-507).

### Words per kind, and every countdown

Each kind has its own words (`interjectionWords`):

- **POI:** Offer POI, Withdraw, Accept, Decline, End POI, Resume speech.
- **Bench:** Ask, Withdraw, Done, Resume argument.
- **Hand:** Raise hand, Lower hand, Give floor to, Decline.

The position carries every instant a seat counts down to: each kind's
request window, each request's lapse, the holder's end and whether the clock
is stopped, the queue, and the cooldowns. The controls show each one as a
countdown.

### Points of information per speech, from the command log

A judge's own ballot read carries each speech's points offered and taken.
They are derived from `round_commands`:

- The log keeps type, actor and database instant, never the payload, so the
  seat names the kind. Only a debater asks for a point, and only the speaker
  answers one.
- A command counts in the speech whose interval its instant falls in.
- ADR 0936's `offer_poi` and `accept_poi` rows count as history.

### Templates

Two casual templates ship:

- **British Parliamentary.** Four teams of two on two benches, eight 7:00
  speeches, no prep during the round, and points from the other bench at
  the defaults. The judge ranks the teams.
- **Moot court.** Appellant and Respondent with two counsel each, four 10:00
  arguments and a fixed 3:00 appellant rebuttal. The bench policy runs at the
  defaults, with the clock running. It seats one judge; a host seats up to
  three through a custom format until the Room can choose its bench size
  (DEC-527, ISSUE-1560).

No WSDC template ships until a reply-seat choice exists (DEC-508).

## The migration

`20261129200038_interjections` is forward and never refuses. It rewrites
stored format revisions, presets, Rooms, Round snapshots, league
`room.floor` settings and every checkpoint that still holds
`point_of_information`:

- An offered point keeps its bounds, with the lapse renamed and a 0–30 s
  cooldown bound added.
- A taken point keeps its timings and gains the 5 s default cooldown.
- A declined point stays declined, and a forbidden one becomes no offer.
- A live checkpoint's offers become requests in their order, an accepted
  point becomes a speaking interjection with an empty queue, and no seat
  starts on a cooldown.

The same migration does three more things:

- It seats the four-team template's sides on their benches.
- It inserts the two templates.
- It adds the five command types to `round_commands.type`, keeping ADR
  0936's as history.

A Round live across the release keeps its point and gains only the 5 s
cooldown after a later decline, withdrawal or lapse.

## Consequences

- **Bots still take no part.** A bot never asks, and no point is taken
  against a bot speaker. Bot interjections are the bot-interjections slice
  (DEC-510 to DEC-512).
- **Moot-court rebuttal reserved from opening time** is not built; the
  rebuttal is a fixed 3:00 (ISSUE-1562).
- **A bench's spoken question is not in the transcript** (DEC-521,
  ISSUE-1561).
- **WSDC** waits on the reply-seat choice (ISSUE-1563), and spectators' hands
  on audience seats (ISSUE-1564).
- **Anonymous judges** are told apart by when their request was asked ("the
  judge who asked at 0:42"), which stays the same while the request stands.
  A viewer who may not know the judges (DEC-98, DEC-174) has no name or seat
  id to tell them apart by.
- **Browser and concurrency proofs** (ISSUE-1565): `round-commands.e2e.ts`
  plays a moderator-granted hand and British Parliamentary's same-bench
  refusal in the browser, and `round-floor-request-order.integration.ts`
  orders concurrent requests by database time, then seat order, against
  PostgreSQL.
- **The checkpoint keeps version 2**: the migration selects rows by key.
