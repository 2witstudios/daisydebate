# 0962: Member invitations through the invite gate

Status: accepted on the owner's behalf (point guard, 2026-11-30: DEC-559 and
DEC-560, open to the owner's confirmation or overrule; slice invite-loop,
tasks LAUNCH-13.1 to LAUNCH-13.8). Amends
[ADR 0124](0124-room-invitations-and-notification-email.md) §7. Admits only
through [ADR 0075](0075-beta-access-gate.md)'s transition and writer. Uses
the mail-intent queue of ADR 0075 and the notification email of
[ADR 0958](0958-one-email-per-moment.md).

## Context

Production launches behind the invite gate (DEC-513), so at launch an
invitation is the only way Daisy grows. A debate needs two people, so it is
also how a member gets a Round at all. Only the owner could admit an address
(ADR 0075's preapproval), and ADR 0124 §7 refused a Room invitation to
anyone without an admitted account. A Room link survived sign-up but left the
newcomer waiting on `/beta`.

## Decision

1. **A member invitation is its own concept** (`member_invitations`,
   `@daisy/protocol/member-invitation`, feature `member-invitations`). It is
   one member's offer to bring one person into Daisy. It is sent either by
   email, bound to that normalized address, or as a one-person link. The link
   is 32 CSPRNG bytes; only their SHA3-256 digest is stored. It is cleared
   when the link is withdrawn or accepted; an expired link's digest goes with
   its row at the retention sweep. It shares no table or type with an operator's
   preapproval or a Room invitation.
2. **It can come from a Room.** An invitation from a Room the inviter hosts
   while it gathers names that Room and a seat kind (debater or judge).
3. **The allowance is one value** (DEC-559). `memberInvitationAllowance` is 5. A member holds at most five invitations: pending ones, and accepted
   ones whose person has not yet sat in a Round. An invitation gives its
   place back once its person reaches a first Round (point guard), or once it
   is withdrawn or expired. A superseded one holds its place until its expiry
   (§5). An invitation expires 14 days after it is sent
   (`MEMBER_INVITATION_DAYS`).
4. **Youth inviters share links** (DEC-560). An account without an adult age
   record (13 to 17, or no record) cannot send an email invitation. Its
   invitation email is never sent. It may create the link and share it
   itself. Nothing about a youth inviter goes into any mail. The question is
   on the counsel brief (YLS-9).
5. **Acceptance is the invitee's act, on `/beta`.** A waiting account is
   offered its invitation: the link its browser holds first, else the oldest
   open email invitation to its verified address. The offer says the inviter
   will see that they joined. Accept is decided by
   `decideInvitationAcceptance` under the invitee's account fence and the
   invitation's row lock. The account must be the invitation's person, by the
   held link or the verified address. It must be admissible by the gate's
   one claim rule, `canBeAdmittedByClaim` in `@daisy/protocol/beta-access`,
   which the preapproval claim now reads too: verified, unrestricted,
   waiting, at the age floor. The inviter must still be admitted. The
   admission goes through `decideBetaAccessChange` and
   `writeBetaAccessChange` under the principal `invitation:<id>`. The
   address is cleared, the link spent, and every other open invitation to
   that address is superseded. A superseded invitation reads to its inviter
   exactly as a waiting one, then expired, and holds its place until its
   expiry, so nothing tells the inviter that the address joined. An account
   is admitted by at most one invitation.
6. **The arrival is the inviter's Room.** Once the admission commits, an
   invitation from a Room hands over to ADR 0124's own `inviteToRoom`, as the
   inviter, with every Room, lobby age and youth rule it keeps, and the
   newcomer lands in the Room. If that is refused or fails, or the invitation
   named no Room, they land on the inviter's profile, where Challenge starts a
   first Round; a failure other than a refusal goes to the scrubbed reporter.
   The `/beta` offer skips an invitation whose inviter is no longer admitted. Never an empty home.
7. **The inviter sees who joined.** The notification kind
   `member_invitation_accepted` (subject `member_invitation`) stands while
   its person is a live, named member. It is emailed after ADR 0958's quiet
   wait, valued as a social moment under the daily ceiling. `/invitations`
   lists each invitation's state and the member who joined.
8. **One invitation email, on the existing queue.** An email invitation owes
   one `member-invitation` mail intent. At send it is withheld (`not-owed`)
   unless the invitation is open and its inviter is an admitted adult with a
   username. It is also withheld when another invitation email reached the
   address in the last 24 hours (a lost provider reply counts as reached,
   however that send ended, and while it still waits to retry; ISSUE-1592).
   One claimed first and still held makes this one
   wait, unspent, for a minute, so the earlier claim's outcome decides and two
   workers never both send. That one-send guarantee holds only while a claim's
   lease is live: a worker that dies mid-send leaves its lease to lapse, and
   until the next claim records the lapse as a lost reply, a sibling may send
   too. It is also withheld when an account at the address is
   already approved, paused or restricted. The inviter's answer is the same
   either way, so nothing reveals whether an address has an account. The
   email names the inviter by username and links to `/beta`, never a secret.
   It stops 23 hours after it was owed, decided on one reading of the clock:
   one never tried ends not owed, one tried before ends perhaps sent, as an
   operator invitation does.
9. **A shared link moves into a cookie.** `/invite/link?token=…` is the one
   request that carries the token in a URL, as a query value, which the
   telemetry scrubbers remove from every reported URL; never a path segment. It sets an HttpOnly cookie for
   the invitation's life and goes on to `/invite`, which names the inviter.
   This is the unlisted-Round-link pattern.
10. **The owner reads counts.** `GET /operator/v1/member-invitations/summary`
    is signed and needs the account collection capability. It returns
    invitations sent in the last 30 days, how many were accepted and how many
    of those people reached a first Round. It also returns the accepted and
    first-Round counts over every invitation still kept. The admin Accounts
    page shows them. They are counts only.
11. **Retention and rights.** An invitation nobody accepted is deleted 30
    days after it expires. An accepted one keeps who invited whom for the
    life of either account. Erasure deletes the subject's sent invitations,
    the one that admitted them, and any to their address, with their unsent
    mail. Export returns the same rows. The privacy notice says all of this,
    held by the legal register test.

## Consequences

- ADR 0124 §7 changes. An address with no account can be invited to a Room
  seat by the host's member invitation; the seat is offered once they join.
  The seat is not held before then. The owner's preapproval stays the
  owner's.
- Club seat invitations (ADR 0148) still do not admit through the gate.
  They say so plainly: a waiting account sent to `/beta` from a club
  invitation's link is told the seat waits until it is admitted, and the
  manager's invite section says someone new waits for beta access first
  (ISSUE-1580).
- An owner overrule is one line: the allowance, the expiry, or the youth
  rule.
