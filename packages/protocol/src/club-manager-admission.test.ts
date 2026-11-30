import { assert, setupRitewayBun, test } from 'riteway/bun';
import { decideClubManagerAdmission } from './club-manager-admission';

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
