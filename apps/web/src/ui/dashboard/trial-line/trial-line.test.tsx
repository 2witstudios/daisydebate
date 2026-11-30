import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { renderAccessible } from '../../../test-support/rendered/accessible';
import { renderMarkup } from '../../../test-support/rendered/markup';
import { TrialLine } from './trial-line';

setupRitewayBun();

describe('TrialLine', () => {
  test('what of the trial is left, with no count', () => {
    assert({
      given: 'a fresh trial and a trial with only the analysis left',
      should: 'name what is left to try, in words',
      actual: [
        renderAccessible(
          <TrialLine
            line={{ kind: 'trial', left: ['casualJudge', 'roundAnalysis'] }}
          />,
        ).textContent(),
        renderAccessible(
          <TrialLine line={{ kind: 'trial', left: ['roundAnalysis'] }} />,
        ).textContent(),
      ],
      expected: [
        'Free to try: an AI-judged casual Round and a Round analysis.',
        'Free to try: a Round analysis.',
      ],
    });
  });

  test('a spent trial is one line to Premium, not a panel', () => {
    const view = renderAccessible(<TrialLine line={{ kind: 'spent' }} />);
    assert({
      given: 'a spent trial',
      should: 'say so and link to Premium, with no Get Premium button',
      actual: [
        view.textContent().includes('You’ve used your free trial.'),
        view.attribute('link', 'See Premium', 'href'),
        view.count('button'),
      ],
      expected: [true, '/premium', 0],
    });
  });

  test('Premium, and nothing to say', () => {
    assert({
      given: 'a Premium holder and a line with nothing true to say',
      should: 'state Premium plainly, and render nothing for none',
      actual: [
        renderAccessible(<TrialLine line={{ kind: 'premium' }} />).textContent(),
        renderMarkup(<TrialLine line={{ kind: 'none' }} />),
      ],
      expected: ['You have Premium.', ''],
    });
  });
});
