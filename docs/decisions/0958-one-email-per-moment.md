# 0958: One email per moment, under a daily ceiling

Status: accepted on the owner's behalf (point guard, 2026-11-30: DEC-554 to
DEC-558, open to the owner's confirmation or overrule; slice
notifications-reach, tasks LAUNCH-11.1 to LAUNCH-11.12). Amends
[ADR 0144](0144-notification-catalogue-and-delivery.md) §1, §5 and §8.
Reads [ADR 0941](0941-premium-launch-offer.md) §8's offer as a named input.

## Context

ADR 0144 gathered emailed notifications into one batched digest per member,
which listed several kinds and linked only to the inbox. Four kinds were
emailed. A member who was away never heard that their tournament Round was
about to start, that their Round analysis was ready, that their tournament
results were out, or that their free trial was used. The launch needs the
moments that bring a member back to reach them by email: each mail does one
thing and opens the right screen in one tap. It must honour every choice and
unsubscribe, follow the youth rules, and send no noise.

## Decision

1. **The catalogue names each emailed kind's wait.** A durable kind is
   `email: 'none'` or `email: { wait }`. The wait is `at-once` (a Room
   invitation, which fills seats, and a tournament Room ready, which is a
   seated Round about to start), `quiet` (15 minutes: a decision or
   analysis, a friend or message request, tournament results) or `next-day`
   (the trial offer, so it never lands on top of the analysis or result
   email it follows). An urgent kind still cannot be emailed.
2. **One email per notification** (DEC-554). `oweNotifications` and
   `resurfaceNotifications` owe one `notification_emails` job per written
   or brought-back row of an emailed kind, due after its wait. A row that
   comes back while its email waits pushes that job back, never more than an
   hour past its first due time, so at most one is queued per notification.
   At send the job re-reads: a live, verified
   member, the all-email switch, the kind's email choice, the row unread,
   its subject standing (Tab's lobby-scoped standing for a fixture kind,
   under the inbox's own read fences). The email waits again while the
   member is online. Its words are one exhaustive switch over emailed kinds:
   a subject line that names the moment and its people by public username,
   never an outcome, and one button to the inbox's own destination for the
   row. The exception is a message request, which opens Messages, because a
   conversation's identifier never reaches the mail provider.
   `notification_digests` and `notifications.digest_id` are dropped.
3. **The moments.** "About to start" is the tournament Room becoming ready
   (DEC-556): a casual Room starts only once every seat pressed Ready in the
   Room, so its seats are already present, and for casual play the
   invitation is the moment. A decision row brought back by the member's
   own analysis says the analysis is ready. Direct messages keep Messaging's
   one unread-messages email (ADR 0144 §9), never one per message.
4. **The trial used** (DEC-557). `premium_trial_used`, about a Round, is
   owed to the reader of a free Round analysis when it is delivered. It is
   also owed to the host of a Round whose AI judge was their free trial,
   when its decision is released. `freeTrialHeld` is the one spelling of
   that reservation. The email is sent only while ADR 0941's own reads
   (`roundAnalysisView`, `aiJudgeTrialView`) still carry `trial-used` for
   that member, so one who bought Premium meanwhile is sent nothing.
5. **The daily ceiling** (DEC-555). `awayMailCeiling` is one value: six
   away mails per member in any 24 hours, notification and unread-messages
   emails together, each queue publishing its sent count. When it binds,
   the lowest-value mail is withheld first (point guard): an offer goes
   while fewer than three went, a result four, a social moment five, a seat
   six. A withheld email ends `daily-ceiling` and its moment stays in
   Daisy. Sent mail decides it, a send that may have reached the provider
   (`delivery-unknown`) included. A place another worker holds right now
   makes the email wait a minute instead, so workers never share the last
   place and none is lost to a send that is then postponed. A sent job
   keeps its member and outlives its notification, so a withdrawn request
   still counts.
6. **Youth email rules** (DEC-558). `premium_trial_used` stands only for an
   account whose durable age record says adult (`accountIsAdult`; no record
   fails closed) and never about a Youth Round. So a 13 to 17 account is
   never owed or sent commercial email. Everything else is the same per-kind
   choices, unsubscribe and ceiling as any member.
7. **The notice says it.** The privacy policy's sentence on away email is
   built from `emailedMomentWords`, a record over every emailed kind, and
   from the ceiling value. The legal register test holds the served text to
   both, so a new emailed kind fails until the policy names it.

## Consequences

- The migration drops any queued digest; the notifications it covered are
  not emailed (pre-ship, DEC-304).
- A burst of moments is several emails, bounded by each kind's wait, the
  online postpone and the ceiling, where a digest was one.
- An owner overrule is one line: a kind's wait, the ceiling, or the value
  order.
- Web push is still not decided; it remains a later slice with its own ADR.
