# 0974: A paid club admits its manager through the invite gate

Status: accepted on the owner's behalf (DEC-568, open to the owner's
confirmation or overrule; slice club-in-one-sitting, task LAUNCH-19.7).
Amends [ADR 0148](0148-club-seats.md) §2 (who may start a club) and §9, and
[ADR 0075](0075-beta-access-gate.md)'s list of access principals. Admits only
through ADR 0075's transition and writer, as
[ADR 0962](0962-member-invitations.md) does.

## Context

Production launches behind the invite gate (DEC-513). A coach or organizer
is the second way Daisy earns: they buy Club seats for a whole squad. Until
now, every club page and route needed an admitted account, and admission
was an operator's step. A coach who signed up to start a club waited on
`/beta` until the owner noticed them, so the second revenue line had an
operator in its first minute. ADR 0962 gave members a way to admit one
person for free. Paying for a club is a stronger signal, and it was no way
in at all.

## Decision

1. **The organizer rule.** `organizerAccess` in `@daisy/auth`
   (`participant-access.ts`), beside `participantAccess`. It covers an adult
   under no suspension or ban whose beta state is `approved` or `pending`. A
   paused (`revoked`) account is not waiting, so it never organizes its way
   back in.
2. **What it opens.** One capability beyond the withdrawals:
   `organization.create`. It is admitted to any account that is approved or
   waiting, unrestricted and at the age floor; organisation creation itself
   requires an adult (`age-band`), so a waiting teen is told why. Organisation creation still allows
   only a school or a family (a club) to a waiting account; a league also
   needs an admitted account and the hosting plan. `canPurchaseClub` is
   `canManageBilling` and organizer access. Premium stays participant-only.
3. **Where it reaches.** On the web side, a waiting account means
   `awaitsApproval` (`@daisy/auth`): waitlisted and `pending`, never paused or
   missing its age record, matching `organizerAccess`. The page access table
   gains the `organizer` requirement. `/clubs` is `organizer`; `/clubs/invitations` stays
   `participant`, so a waiting invitee is still sent to `/beta`. A route opts
   in by name with `admitsWaiting`: the clubs list, a club's seats and billing
   reads, and the admission. Checkout, the portal and starting a club are
   already decided by the evaluator. A restricted account never passes. Seat
   commands, seat-count changes, invitations and releases stay member-only.
4. **Payment is the signal.** A club's waiting manager is admitted only
   while the club plan gives access (a verified paid period, or its renewal
   grace). Starting a club alone admits nobody, so the gate cannot be
   bypassed for free. `decideClubManagerAdmission`
   (`@daisy/protocol/club-manager-admission`) is the pure rule. It needs the
   subject to be the club's manager, waiting, paid, an adult, and passing the
   gate's own claim rule (`canBeAdmittedByClaim`: verified, unrestricted, at
   the floor).
5. **The manager's own act, in lock order.** `POST /api/clubs/<id>/admission`
   ("Enter Daisy" on the paid club's Seats and Billing) takes the account
   fence first, then the club row and its billing rows: the order every club
   write keeps. The billing sync path is untouched, because it holds the club
   without the owner's account fence. The application decides from the facts
   read under those locks. An admission is `decideBetaAccessChange` and
   `writeBetaAccessChange` under the principal `club:<organisation id>`.
   `account_access_events_principal_check` admits that shape; it is widened
   `NOT VALID`, then validated in a block that cannot block a release.
6. **Finding it.** A waiting account with clubs released sees "Running a
   team?" on `/beta`, leading to `/clubs`.

## Consequences

- An organizer goes from sign-up to a paid club and into Daisy with no
  operator step. The owner still sees every admission in
  `account_access_events`, by its principal.
- Seat holders are let in by their accepted seat since
  [ADR 0977](0977-a-club-seat-lets-its-member-in.md).
- An owner overrule is three small changes: drop `organization.create` from
  `organizerCapabilities`, narrow `canPurchaseClub` back to participants, and
  have `decideClubManagerAdmission` refuse every case (or drop the admission
  route). The last matters for a waiting manager who already paid: without it
  they could still let themselves in.
