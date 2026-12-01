# 0950: Bots in interjections

Status: accepted (owner instruction of 2026-11-29, product decisions
DEC-510 to DEC-512 delegated; DEC-538 to DEC-545 recorded by the builder;
slice bot-interjections, tasks BOTI-1 to BOTI-7 and INTX-20; closes
ISSUE-1543). Amends [ADR 0122](0122-authored-bot-speech.md) (a speech holds
and resumes, a bot hears in a speech, and a restarted speech buys one
continuation, the exception to its decision 3, DEC-395),
[ADR 0920](0920-bot-speech-machines.md) (a restart rebuilds from the stored
Round) and [ADR 0921](0921-bot-debates-release.md) (a second release flag,
frozen the same way). Supersedes the sentences of
[ADR 0939](0939-interjections-one-floor-request-feature.md) that say bots
take no part in interjections.

## Context

ADR 0939 built points of information, bench questions and raised hands as
one floor-request feature, and kept bots out of it. A bot never asked, and
no point was taken against a bot speaker. A bot speech today is one bought
answer played phrase by phrase (ADR 0122, ADR 0920). A barge-in cuts and
drops it, and a restart starts the segment's duty afresh.

A disciplined human debater takes one or two points, at a sentence
boundary, never lets an offer lapse unanswered, replies briefly and goes on.
They offer points of their own at moments the speaker cannot predict. A bot
must do the same by a fixed rule, so that a Round can be replayed and
reviewed. The model writes the words, but never decides the timing.

## Decision

### Release: a second flag, frozen on the Round (DEC-512, DEC-539)

- **The flag.** A release flag `bot-interjections`, safe default off,
  depends on `bot-debates`.
- **The freeze.** Start round's freeze decides it for the charged host
  (`chargedHostOf`), in the freezing transaction, under the Flags lock with
  a snapshot read after it, as an admission is (ADR 0118). It records the
  answer in `rounds.bot_interjections` and never refuses the launch.
- **When it is true.** Only when the cast seats a bot debater and the rules
  freeze at least one interjection policy.
- **Nothing reads the flag after the freeze** (ADR 0921 §6). The engine,
  the view and the bot runtime read only the stored fact.

**Why the fact is not in the rules snapshot.** `rounds.rules_snapshot` is
the fully resolved ruleset, and every value in it traces to the format
definition or the Room's configuration (`roundRulesSchema`). The same format
and settings always compile to the same rules. A release flag is neither:
it is an account-scoped admission decided at one instant, like ADR 0921's
bot reservation. If the flag lived in the rules, identical configurations
would produce different rules, and the rules would no longer be a pure
function of what the host chose. The fact therefore sits beside the rules,
on the Round.

### Legality: bots under the same rules as people

`round-command-legality.ts` stays the one home. Only where the Round's fact
is on:

- **A bot debater may ask for a point of information** under exactly a
  person's rules: requester, side or bench, window, once at a time, and
  cooldown.
- **A present bot speaker is the granter** of speaker-granted kinds. It
  grants and declines, and people may offer against it. A bot seat is
  present on the same terms as a person: until it leaves.
- **A bot holder ends its own interjection.**
- **What never changes.** A bot never asks a bench question or raises a
  hand. An AI judge never interjects, whether the fact is on or off. With
  the fact off, every refusal is word for word what ADR 0939 shipped.

The judge's points-per-speech count matches a bot seat's commands through
its AgentRuns, since an agent's command stores its service, not an actor.

### Presses: fresh ids, decided from the stored Round (DEC-538)

- **The path.** A bot seat sends `request_floor`, `grant_floor`,
  `decline_requests` and `end_interjection` through the shared Round
  command operation, as its claim's scoped AgentRun, naming the live
  segment's `sequence`.
- **The claim.** The command path accepts an agent only while it holds a
  current lease on the live segment. Every bot debater already claims every
  live segment, so an opponent presses during the other side's speech.
- **Fresh ids.** Each press takes a fresh id. `commandId` is a cuid2, and
  ADR 0018 forbids derived identifiers, so a deterministic id is not
  available.
- **Idempotent by state.** Before every press, the seat reads the
  checkpoint's interjection state and its own interjection commands in the
  segment, and decides again.
  - A press whose outcome is unknown is never resent blindly. The next
    read shows whether it committed.
  - A CONFLICT is final for that decision.
  - A press whose read has not yet caught up with it waits for a fresh
    read, so a retry or a restart never repeats a press.

### The bot as speaker (DEC-510, DEC-541, DEC-543)

- **When it decides.** At its sentence boundary, or 1 s before the
  earliest standing offer lapses, whichever comes first. The boundary is
  the instant it would publish its next phrase, about 310 ms before the
  current one ends, because the publisher writes ahead.
- **Accept.** It takes the earliest offer (by database time, then seat)
  when all of these hold:
  - it has taken fewer points than its quota this speech: 1, or 2 when the
    speech is 7:00 or longer;
  - at least 60 s have passed since its last point ended;
  - the unprotected time left is at least the policy's maximum.

  Otherwise it **declines every offer**.

- **Hold.** Playback holds at the boundary. The bought answer, its voiced
  phrases and the cursor are kept, never dropped.
- **Hear and reply.** It hears the holder only while the point lasts. At
  the grant it voices "Thank you." When the holder's words reach the
  transcript, it prepares one reply sentence of 20 words or fewer.
- **Resume.** When the point ends (by the holder, the maximum or anyone
  else), it says the reply, or "Thank you." if the reply is not ready
  within 1.5 s. It then resumes from its cursor, and the existing
  time-left rule fits the rest.
- **It never ends a point early.**
- **After its last phrase.** A point granted during the last phrase is
  answered: the bot says its reply, then its speech is over. Every later
  offer is declined at once, so none lapses unanswered.

### The bot as opponent (DEC-511, DEC-542, DEC-544)

- **Who offers.** A seat takes part as an opponent only under `other-side`
  or `other-bench`, from another side or another bench. The shared
  legality decides every offer, and an excluded speech takes none.
- **The window.** W runs from the protected start to the protected end of
  the speaker's speech.
- **Two instants:**
  - W.start + |W|·(0.20 + 0.20·u₁)
  - W.start + |W|·(0.60 + 0.20·u₂)

  with uᵢ the first 32 bits of SHA3-256(round, sequence, seat, i) / 2³².
  They are replayable from the stored Round, yet differ from Round to
  Round, so a speaker cannot learn them from play. They are not secret:
  anyone reading the ids in the Round view could compute them. No stored
  secret is added, since it would have to be stored per Round to keep them
  replayable (DEC-545).

- **When it skips an instant:**
  - its side or bench already had a point accepted this speech;
  - another offer from its side is standing;
  - its cooldown is running;
  - it is speaking.

  At most one of its points is accepted per speech.

- **The question** has 15 words or fewer. It is generated from the
  transcript 10 s before the instant and fully voiced before the offer is
  sent. If it is not ready by the instant, the bot skips that instant.
- **Late instants.** An instant may be offered up to 2 s late. After that
  it counts as passed and is never offered, also after a restart.
- **The grant.** When the bot is granted, it plays its question at once,
  with no generation wait. When its audio has played out, it sends
  `end_interjection` itself, so the point never runs out in silence.

### Restarts (INTX-20, BOTI-5, DEC-540, DEC-544)

A claim starts from what the stored Round says about its segment: the lines
said, the seat's role in points, the stored speaking intervals and its own
commands.

- **Cross-examination (INTX-20).**
  - If the seat's own line comes after its peers' last line, its question
    or answer stands: it waits and never says it again.
  - If a peer's line comes after the seat's own last line, an answer is
    owed, so a restart never drops it.
  - A restarted asker does not press an unanswered question: its last line
    may already have been the press.
- **A speech.** A restarted speaker with lines already said buys one
  continuation answer per claim. It carries its own stored lines and
  continues after the last complete phrase without repeating any of them.
  No speech plan is stored, so a continuation is how the cursor is
  resumed.
- **Mid point, as the speaker.** If the point is still on, the rebuilt
  speaker is answering it. It replies, or says "Thank you.", and then
  continues.
- **The quota** counts the stored grants of the speech.
- **As opponent.** Instants already passed or offered are not offered
  again. A restarted holder whose question is already stored ends its
  point; otherwise it says its question.

### Content and accounting

- **The two new answer kinds.** A point's question and reply are language
  answers marked `point`. Their prompts live beside the debater's
  (`round-debater.ts`), and the edge trims each to one sentence.
- **The speech's own answer.** A point's line is bought beside it, never in
  place of it, so the one-answer-per-speech rule ignores point answers.
- **Its bound.** The server admits a point's line only for a seat with a
  part in a speech's points: its owner, or a seat its policy lets offer. It
  admits at most four language lines per seat per speech (two questions and
  two replies), counted under the admission lock. Point voices fall under
  the seat's existing spoken-characters budget.
- **Its window.** A point's line, and its voice, are prepared without the
  floor: an opponent voices its question before it is granted one. They
  need only a live segment in a Round whose bots interject. Playing a line
  still needs the floor.
- **The transcript.** Every point line is authored into the transcript as
  it plays (ADR 0122).

## Consequences

- **What is replayable.** The timing and every choice are deterministic,
  given the stored Round. The words are the model's. The bot corpus gains
  fourteen virtual-clock logs, and the 170 earlier ones are unchanged.
- **A second provider call.** A bot that restarts mid speech pays one
  bounded extra language call to continue, instead of ending its speech.
- **Hearing in speeches.** A bot opens its listen-only hearing during a
  speech only while a point it answers is on.
- **Staging.** Like `bot-debates` (ADR 0921), `bot-interjections` resolves
  on by default on staging until an operator sets it.
- **What this supersedes in ADR 0939:**
  - "bots and AI judges never ask" now reads: AI judges never ask, and a
    bot debater asks a point only where its Round froze bot interjections
    on.
  - "No points are taken against a bot speaker" and "Bots still take no
    part" hold only where that fact is off.
  - The points-per-speech count no longer names only actors.
