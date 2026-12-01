import { assert, setupRitewayBun, test } from 'riteway/bun';
import { renderAccessible } from '../../test-support/rendered/accessible';
import { AiJudgeTrialOffer } from './ai-judge-trial-offer';

setupRitewayBun();

test('the host is offered Premium once the free AI-judged Round is used (DEC-515)', () => {
  const alone = renderAccessible(<AiJudgeTrialOffer panelShown={false} />);
  const second = renderAccessible(<AiJudgeTrialOffer panelShown />);
  assert({
    given:
      'the offer alone on the screen, then beside the analysis card’s panel',
    should:
      'show the Premium panel with a way on, then only a line, never a count',
    actual: [
      alone.text('status').includes('That was your free AI-judged Round'),
      alone.attribute('link', 'Get Premium', 'href'),
      alone.has('button', 'Not now'),
      second.has('link', 'Get Premium'),
      second.attribute('link', 'See Premium', 'href'),
      /\d/.test(alone.textContent() + second.textContent()),
    ],
    expected: [true, '/premium', true, false, '/premium', false],
  });
});
