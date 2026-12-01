# 0971: Cross-examination with a bot is an exchange

Status: proposed with slice bot-cross-examination (tasks CXC-1 to CXC-13),
under the owner's instruction of 2026-11-29 to make cross-examination against
a bot real enough to practise. Written in #944, which this PR carries onto a
main that had gained [ADR 0950](0950-bots-in-interjections.md). The rulings marked "for the owner" below were
made on the owner's behalf by the builder and stay open until the owner
confirms or overrules them. Amends §6 of
[ADR 0122](0122-authored-bot-speech.md) (the opening hold) and the rulings
DEC-397 (one press) and DEC-398 (brief speech is no turn) recorded in
[round bot workers](../architecture/round-bot-workers.md). §5 of ADR 0122's
amendment stands: capture is still the one source of a person's words.

## Context

Read at `9803c3cd`, a bot in cross-examination waited for certainty at every
step and threw work away when it was wrong:

- **A talk-over cost the answer.** Any sound over the bot's audio for 200 ms
  stopped it, discarded the answer and every voice it had bought, and made
  it owe a new answer to whatever that sound was, "however brief". A cough
  or "mm-hm" therefore cost a second answer: 900 ms for the turn to end, up
  to 4 s for a line that never came, then a fresh model and voice call.
- **A one-word reply was not a turn.** Speech under 400 ms owed nothing, so
  an asking bot ignored "yes" and pressed its question 8 s later.
- **The bot answered everything, or nothing.** A witness answered "okay,
  thank you" with another speech. An asking bot pressed once and then sat
  silent for the rest of the segment.
- **First audio waited on things that did not need to come first.** A short
  opening phrase waited for the next one or two voices (nearly every
  cross-examination answer is short). A turn started only on the seat's
  next 50 ms pulse. Seven Round-locked transactions ran in a row before the
  first frame, two of them the same authority read back to back.
- **The prompt asked for "at most 50 words" and nothing else**, for both
  roles. Difficulty was one word in the persona line.
- **Nothing measured a turn.** No log said how long after a person stopped
  the bot began.

## Decision

### A talk-over hushes; it never drops (CXC-1, CXC-2, CXC-3)

The duty stays on the same turn. A peer speaking over the bot's audio raises
`hush`: the phrase in play is stopped and its queue cleared at once, as
before, and its line closes cut at the words that played. Nothing bought is
released. That peer is mid-turn, so the floor wait the speaker already had
holds every further phrase until their turn ends. Then:

- under 700 ms of speech it was an interjection: the phrase is said again as
  a new line, from its own voice (nothing is bought), and the answer goes on;
- longer, and it was a turn of their own: it is owed an answer, which
  replaces the interrupted one, as a newer peer turn always has.

Two refinements keep this from sounding mechanical:

- **Mostly heard is said.** In cross-examination a phrase three quarters
  heard when it was cut is not repeated; the answer goes on from the next.
  Its line still records only what played. A speech keeps ADR 0122 §4: every
  cut phrase is said again.
- **Twice, then only for speech that goes on.** After two interjections in a
  row over one phrase, a further sound does not hush it at once, so an echo
  or a noisy room cannot stop every sentence. The turn machine reports when
  a turn's speech passes 700 ms (`sustained`), and that still hushes the
  phrase: a person who keeps talking always takes the floor. A sound said
  through is still a talk-over: if it ends under 700 ms it was an
  interjection, and the answer it talked through goes on, bought once.

The hearing times sounds and does not know their words, so a curt "stop"
under 700 ms is taken for an interjection too. The bot goes on, and a
person who means it says more, which takes the floor.

`Yielded: audio`, the state the old rule left behind, cannot be reached and
is deleted.

### Brief sounds resolve in half a second (CXC-4)

The turn machine ends a turn after 500 ms of quiet when it held under 700 ms
of speech, and after 900 ms otherwise. The pause exists to let a speaker
gather a sentence; an interjection or a one-word reply has none to gather.
The machine now owns how long a turn's speech lasted (`spokeForMs`) and how
long ago it ended (`silentForMs`), which the activity layer used to derive.

### A brief turn is answered once it has words (CXC-5, for the owner)

Speech under 400 ms heard while the bot waits is owed an answer, marked
`brief`. The answer is written only if capture puts that turn's words in the
transcript within the 4 s any turn's words are waited for (a one-word
answer's line lands as late as a question's, and one called a sound too
soon would never be answered); otherwise it was a sound, nothing is
bought, and the asking seat's question is still unanswered. This amends DEC-398, which
let every such turn go. Heard while a turn is owed or under way, a brief
sound still owes nothing.

### A reply may pass (CXC-6, for the owner)

A reply to a peer's turn may be the single word `PASS`: the model's whole
answer that those words asked nothing of the seat. The generation recognises
it before any phrase is handed on, produces none, and records the call's
usage; the duty settles the turn as `passed`. A witness stays silent after
"okay"; a questioner waits out "um". The seat's own opening and its pressed
question are never offered the pass and are always said.

A pass costs one short language call. That is the price of telling "thank
you" from "why?" without hearing words in the bot's own ear.

### The asking seat presses, then moves on, then waits (CXC-7, for the owner)

A question that meets 8 s of silence is pressed, as DEC-397 ruled. If the
pressed question meets 8 s of silence too, the seat asks a different one,
once, and then only waits. A sound with no words, or a pass, leaves the
question open and counts its silence afresh, with the presses it had left:
it never starts the cycle again, so a cough after the different question
buys no further one. A peer turn carries that state (`onSilence`) from
the wait it ended, because a pass answers nothing; a press or move-on still
owed or bought but never voiced leaves the question as it found it.

### First audio is sooner (CXC-8)

- A cross-examination turn holds no opening for later voices. A beat between
  two short sentences is how people talk; a second of silence before the
  first is not. This amends ADR 0122 §6, which stands for speeches.
- A turn starts when the one before it ends, and a turn that replaces
  another starts when that one has stopped, without waiting for a pulse.
- The deadline read runs beside the first voice; only the first phrase's
  start waits on it. The floor is read after it, so a peer who began while it
  was read is waited out, never started over.
- Settling a language answer or a voice records usage and reads no authority
  of its own. The deadline read and each phrase's authorization already
  verify the claim, so two of the seven transactions were repeats. A point's
  line ([ADR 0950](0950-bots-in-interjections.md)) is the exception: it is
  voiced before its seat holds a floor, so no phrase authorization stands
  behind it yet, and its settlement still re-checks the point's own window.

### A cross-examination turn is briefed and bounded (CXC-9)

The prompt briefs a questioner and a witness separately: one question of at
most 25 words, or a direct answer of at most 35 that opens with the answer
itself; the seconds left, and one last question under 20 s; the level's own
behaviour (a beginner asks open questions and concedes, an advanced bot
leads and volunteers nothing); a line that was cut off is not started again;
and a reply written after the wait for the other side's words ran out asks
for them rather than answering an older line. A turn may write at most 400
tokens, in phrases of about a sentence, so a phrase said again is short. The
prompt's word limits keep the turn short; the token bound only stops a
monologue, and leaves room for the reasoning tokens a model spends before
its first word, which count against it (a bound reasoning could exhaust
would leave the seat silent).

### Each turn is traced (CXC-10)

`round.speaking.observed` logs `answer.language`, `answer.voice`,
`answer.started` and `answer.resumed` with their milliseconds and the Round
id: no text, audio or identity. `answer.started` runs from the peer's last
word, as the bot's hearing timed it, to the request for the first audio that
then played. It leaves out the media hop to and from each listener.

### The bot is drawn in its tile (CXC-12)

[ADR 0053](0053-live-video-self-hosted-livekit.md) made the bot's portrait
its visual in a Round, yet its tile showed two initials. A bot with a shipped
character is now drawn there, from the same looks Train shows, and its mouth
moves only while LiveKit reports its microphone speaking. The portrait's
mouth no longer moves when it is pointed at unless the caller asks for that
(`pointable`), which only Train's choice of opponent does: in a live Round a
moving mouth has to mean the bot is being heard. A bot with no shipped
character keeps its initials; none is invented.

## Amendment 2026-12-01: an interjection's words decide (CXC-13)

The hearing times sounds and does not know their words, so a talk-over under
700 ms was always taken for an interjection, a curt "thank you" or "yes"
included. Capture does know, a moment later, so the turn now waits for it.

- After a talk-over that proved brief, the bot stays quiet until capture
  says what the sound was. A line in the transcript makes it that peer's
  turn, however short: a reply to it is owed (the model may pass) and
  replaces the interrupted answer. Capture having heard the stretch through
  with no line (`transcript_observations`, which it already writes) means
  no words: the answer goes on as before. The read returns `line`, `none` or
  `pending`, so a cough is settled as soon as capture is done with it, not
  at the wait's 4 s cap; the cap still bounds it.
- A sound of the same length heard in a silent beat between two phrases, or
  while the answer is bought but not yet voiced, is an interjection too,
  though it silenced nothing, and its words decide the same way.
- A turn that ends while an interjection over its last phrase is unheard
  owes that sound as a brief turn, answered only if it had words.
- A run of brief sounds from one peer (a cough, then "yes") is owed as one:
  the line of any of them answers for the run.
- A cross-examination turn ends once its audio has played out, not when its
  last frames are handed over, so a talk-over in the final moments of an
  answer (all of a one-word answer) is said again like any other.
- A hush that lands while a phrase's line is still being written counts what
  played of it, so a phrase mostly heard is not said again whole.
- Only a reply that opens with the capital token, or is the word "pass"
  alone, passes: "Pass. The bill should pass because..." is said. A reply
  that ran into its token bound drops its unfinished sentence.

An independent review of #944 found the last three, and three that #971
fixed on its own (the floor read after the deadline read, the press ladder
across passes, a third short sound said through). Each is pinned by a corpus
round or a duty test, and `bun bots:sabotage` gains a mutation for the
interjection rule, the wait for its words, the last-phrase replay and the
pass token.

## What this does not change

- **The bot still does not transcribe what it hears.** An answer still waits
  for capture's line, up to 4 s. That wait is the largest part of the time
  from a person's last word to the bot's first, and this slice does not
  shorten it. Hearing words in the bot's own listener would, and is a
  decision of its own: it amends ADR 0122 amendment §5 and, with a streaming
  vendor, adds a data processor.
- Capture's clip pause and batch cadence, streaming voice synthesis, the
  bot's connection across segments, a cross-examination drill format, a bot
  questioner who interrupts a long answer, and a signal to the browser that
  the bot is thinking.

## Consequences

- Against main with ADR 0950's corpus, 15 logs changed, 2 were renamed for
  what they now show, and 33 were added; no ADR 0950 log changed. A
  talk-over's log now shows the answer kept until the peer's turn ends; a
  replaced turn starts when the old one has stopped rather than at the next
  scripted wake; the pressed question is followed by a second. The added
  logs are 13 named rounds (one shows a peer who starts during the deadline
  read waited out) and a generated family of 20 cross-examinations with
  brief sounds, wordless sounds, talk-overs and passes.
- Two walk properties are new: an exchange of any shape buys each phrase
  once, says lines in order and starts nothing over a peer; and a
  respondent's answer interrupted by up to two interjections goes quiet at
  once for each, is bought once, said once, and has every phrase heard.
- `bun bots:sabotage` gains eight mutations, one for each rule above and
  one for the order of the hard stop and floor reads.
- No schema, migration or stored contract changes. No new data class,
  purpose or processor: the pass and the briefing send the same transcript
  to the same model under the same zero-retention routing.
