# 0977: A club seat lets its member in, and a member may leave the club

Status: accepted on the owner's behalf under DEC-568, open to the owner's
confirmation or overrule. Slice club-first-round, tasks LAUNCH-19.9 to
LAUNCH-19.12; point guard, Delivery 7293. Extends
[ADR 0974](0974-a-paid-club-admits-its-manager.md) from the manager to the
seat holders. Amends [ADR 0148](0148-club-seats.md) §2 and §8, and supersedes
[ADR 0962](0962-member-invitations.md)'s consequence that club seat
invitations do not admit (ISSUE-1580).

## Context

ADR 0974 let a paid club's waiting manager into Daisy. A manager who brings a
squad still could not bring the squad in: a seat invitation to a waiting
account could not be answered, and #972 could only say so. The club had no
way to a first Round and no way out for a member. The invitation page also
promised a leave that did not exist.

## Decision

1. **One concept: a paid club admits an account.** The pure rules live in
   `@daisy/protocol/club-admission` (renamed from `club-manager-admission`):
   - `decideClubManagerAdmission`: the manager, who must be an adult.
   - `decideSeatAdmission`: a member accepting a seat. They must be waiting,
     the plan must give access now, and the gate's own claim rule must allow
     them (verified, unrestricted, at the age floor of 13). Unlike the
     manager, a seat holder may be 13 to 17, as a member invitation's invitee
     may be (ADR 0962).

   Both write through `admitThroughGate`, the gate's transition and writer,
   under the principal `club:<organisation id>`. No new principal shape, so
   no migration.

2. **A club lets in no more members than the seats it pays for.** Over its
   life, a club's seat admissions are bounded by its paid seat count now. They
   are counted from its own `club:<id>` access events, excluding its manager,
   under the club row lock, so concurrent accepts count in turn. Removing a
   holder and inviting someone else never opens the gate again for free.
   Buying more seats raises the bound, because payment is the signal. An
   index on the access events' principal keeps the count cheap.
3. **No one waits with a seat.** A waiting account takes a seat only when
   the seat lets it in (`seatAcceptRefusal`). Otherwise the accept is
   refused by name and the invitation stays open: `seat-not-paid-yet` for an
   unpaid plan, `seat-admissions-spent` past the bound, `seat-cannot-admit`
   by the gate's rule. It can accept once the club has paid or bought more
   seats. An account already admitted takes a seat on any plan, as before.
4. **Admission is part of the accept.** The seat accept already takes the
   invitee's account fence, then the club, then its billing rows. Admission
   is written in that same transaction once the seat is taken.
5. **Where a waiting invitee reaches.** `/clubs` is one access area,
   `club`: a participant, or an account awaiting approval. Invitations are
   inside it, and their read and answer routes admit waiting accounts. A new
   invitee who lands on `/beta` from the invitation email is led on to the
   invitation. ISSUE-1580's sentences go.
6. **A first official Round** (LAUNCH-19.10). On a paid plan, an admitted
   manager sees Hold a Round on Seats. For each ladder with funded holders it
   shows the official standing lobby that fits them (`defaultStandingLobby`:
   Youth for under-18, Open for adults) and a link to `/play/room?lobby=<id>`.
   The Room's create path rechecks the lobby in its transaction, and club
   staff may host Youth. Holders are named by username for the Room's Invite
   people dialog. No new command.
7. **The youth path** (LAUNCH-19.11). The open invitation view carries the
   invitee's ladder, never an age (ADR 0151 §8). A Youth invitee is told the
   media release comes next. On accept they move to Settings › Media release,
   which asks a parent or the club. Playing in Youth needs no guardian. A
   guardian-addressed notification waits for counsel (ISSUE-1623).
8. **Leaving** (LAUNCH-19.12). `decideClubLeave` frees the leaver's seat as
   a removal does and refuses the manager. The leave runs in the club order:
   holders' fences, then the club, then billing rows. It rewrites the grants,
   so Premium lasts to the end of the UTC day, and ends the membership through
   Tab's writes: `endSeatMembership`, beside `activateSeatMembership`, which
   ends the membership, revokes the member's organisation grants and bumps
   the user version. Route: `POST /api/clubs/<id>/leave`. `/clubs` offers it,
   and Settings › Billing's seat panel leads there.

## Consequences

- A manager's whole squad comes in through its paid seats, with no operator
  step. Every admission is an access event under the club's principal.
- Tab's own `end-membership` still leaves a seat with a non-member
  (ISSUE-1622).
- An owner overrule of DEC-568 now also includes making
  `decideSeatAdmission` skip every case. Changing the bound is one line in
  `decideSeatAdmission`.
