import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  decideClubManagerAdmission,
  decideSeatAdmission,
  seatAcceptRefusal,
} from './club-admission';

setupRitewayBun();
const manager = 'm'.repeat(24);
const waiting: Parameters<typeof decideClubManagerAdmission>[0]['account'] = {
  verified: true,
  erased: false,
  restricted: false,
  state: 'pending',
  ageBand: 'adult',
};
const decide = (
  over: Partial<Parameters<typeof decideClubManagerAdmission>[0]> = {},
  account: Partial<typeof waiting> = {},
) =>
  decideClubManagerAdmission({
    subjectUserId: manager,
    managerUserId: manager,
    paid: true,
    ...over,
    account: { ...waiting, ...account },
  });

test('decideClubManagerAdmission', () => {
  assert({
    given: 'the waiting, verified adult manager of a paid club',
    should: 'admit them (DEC-568)',
    actual: decide(),
    expected: { kind: 'admit' },
  });
  assert({
    given: 'a club that is started but not paid',
    should: 'admit no one: creating a club alone is not the signal',
    actual: decide({ paid: false }),
    expected: { kind: 'refused', reason: 'not-paid' },
  });
  assert({
    given: 'someone other than the manager',
    should: 'refuse',
    actual: decide({ subjectUserId: 's'.repeat(24) }),
    expected: { kind: 'refused', reason: 'not-manager' },
  });
  assert({
    given: 'an account already admitted, paused (revoked) or erased',
    should: 'refuse as not waiting: a club never re-admits a paused account',
    actual: [
      decide({}, { state: 'approved' }),
      decide({}, { state: 'revoked' }),
      decide({}, { erased: true }),
    ],
    expected: [
      { kind: 'refused', reason: 'not-waiting' },
      { kind: 'refused', reason: 'not-waiting' },
      { kind: 'refused', reason: 'not-waiting' },
    ],
  });
  assert({
    given: 'an unverified, restricted or under-18 waiting account',
    should: 'refuse by the gate claim rule and the adult manager rule',
    actual: [
      decide({}, { verified: false }),
      decide({}, { restricted: true }),
      decide({}, { ageBand: '16-17' }),
      decide({}, { ageBand: null }),
    ].map((answer) => answer.kind === 'refused' && answer.reason),
    expected: [
      'not-admissible',
      'not-admissible',
      'not-admissible',
      'not-admissible',
    ],
  });
});

test('decideSeatAdmission (LAUNCH-19.9)', () => {
  const seat = (
    paid: boolean,
    account: Partial<typeof waiting> = {},
    admittedBySeats = 0,
  ) =>
    decideSeatAdmission({
      paid,
      account: { ...waiting, ...account },
      seatCount: 2,
      admittedBySeats,
    });
  assert({
    given:
      'a waiting adult and a waiting 16-17 accepting a seat of a paid club',
    should: 'admit both: a seat holder need not be an adult',
    actual: [seat(true), seat(true, { ageBand: '16-17' })],
    expected: [{ kind: 'admit' }, { kind: 'admit' }],
  });
  assert({
    given:
      'an unpaid club, an admitted, paused or erased account, and an unverified, restricted or age-unknown one',
    should: 'admit no one, saying why, while the seat is still taken',
    actual: [
      seat(false),
      seat(true, { state: 'approved' }),
      seat(true, { state: 'revoked' }),
      seat(true, { erased: true }),
      seat(true, { verified: false }),
      seat(true, { restricted: true }),
      seat(true, { ageBand: null }),
    ].map((answer) => answer.kind === 'skip' && answer.reason),
    expected: [
      'not-paid',
      'not-waiting',
      'not-waiting',
      'not-waiting',
      'not-admissible',
      'not-admissible',
      'not-admissible',
    ],
  });
});

test('a club lets in no more members than the seats it pays for (LAUNCH-19.9)', () => {
  const seat = (admittedBySeats: number, seatCount = 2) =>
    decideSeatAdmission({
      paid: true,
      account: waiting,
      seatCount,
      admittedBySeats,
    });
  assert({
    given:
      'a 2-seat club that has let in 1 member, then 2 (a seat freed and offered again), then the same after buying a third seat',
    should:
      'admit while under the paid seat count, never by recycling a freed seat, and again once more seats are paid for',
    actual: [seat(1), seat(2), seat(2, 3)],
    expected: [
      { kind: 'admit' },
      { kind: 'skip', reason: 'admissions-spent' },
      { kind: 'admit' },
    ],
  });
});

test('seatAcceptRefusal: no one waits with a seat (ADR 0977)', () => {
  assert({
    given:
      'a seat that admits, an account not waiting, an unpaid plan, spent admissions and a refusal by the claim rule',
    should:
      'let the first two accept and refuse the rest by name, leaving the invitation open',
    actual: [
      seatAcceptRefusal({ kind: 'admit' }),
      seatAcceptRefusal({ kind: 'skip', reason: 'not-waiting' }),
      seatAcceptRefusal({ kind: 'skip', reason: 'not-paid' }),
      seatAcceptRefusal({ kind: 'skip', reason: 'admissions-spent' }),
      seatAcceptRefusal({ kind: 'skip', reason: 'not-admissible' }),
    ],
    expected: [
      null,
      null,
      'seat-not-paid-yet',
      'seat-admissions-spent',
      'seat-cannot-admit',
    ],
  });
});
