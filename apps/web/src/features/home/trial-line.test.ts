import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import type { TrialStanding } from '@daisy/db/stores/billing';
import { homeTrialLine } from './trial-line';

setupRitewayBun();

const standing = (
  casualJudge: TrialStanding['casualJudge'],
  roundAnalysis: TrialStanding['roundAnalysis'],
): TrialStanding => ({ casualJudge, roundAnalysis });

describe('homeTrialLine', () => {
  test('a fresh free account', () => {
    assert({
      given: 'an adult whose trial admits both kinds',
      should: 'name both as left to try',
      actual: homeTrialLine(standing('trial', 'trial'), 'adult'),
      expected: { kind: 'trial', left: ['casualJudge', 'roundAnalysis'] },
    });
  });

  test('a half-spent trial', () => {
    assert({
      given: 'an adult who has used the free AI judge but not the analysis',
      should: 'name only the analysis',
      actual: homeTrialLine(standing('used', 'trial'), 'adult'),
      expected: { kind: 'trial', left: ['roundAnalysis'] },
    });
  });

  test('a spent trial', () => {
    assert({
      given: 'an adult who has used every kind',
      should: 'say the trial is spent',
      actual: homeTrialLine(standing('used', 'used'), 'adult'),
      expected: { kind: 'spent' },
    });
  });

  test('Premium', () => {
    assert({
      given: 'an adult whose every kind is included',
      should: 'say they have Premium',
      actual: homeTrialLine(standing('included', 'included'), 'adult'),
      expected: { kind: 'premium' },
    });
  });

  test('never on a guess, never to a minor', () => {
    assert({
      given:
        'a failed read, a Youth account, an account with no age record, and an unavailable kind',
      should: 'say nothing',
      actual: [
        homeTrialLine(null, 'adult'),
        homeTrialLine(standing('trial', 'trial'), '16-17'),
        homeTrialLine(standing('used', 'used'), null),
        homeTrialLine(standing('used', 'unavailable'), 'adult'),
      ].map((line) => line.kind),
      expected: ['none', 'none', 'none', 'none'],
    });
  });
});
