import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  renderAccessible,
  type AccessibleView,
} from '../../test-support/rendered/accessible';
import { PremiumPage } from './premium-page';
setupRitewayBun();

const hrefs = (view: AccessibleView) =>
  view.all('link').map((link) => link.getAttribute('href'));

test('public Premium terms say unlimited at the $10 launch price, with no counter', () => {
  const view = renderAccessible(<PremiumPage />);
  const text = view.textContent();
  assert({
    given: 'the public Premium page',
    should:
      'state the $10 launch price kept while subscribed, unlimited AI use, the fair-use ceiling, the free trial and continuing authorized reads (DEC-514, DEC-515)',
    actual: [
      'Premium · $10/month',
      'Get Premium · $10/month',
      'Launch price, yours for as long as you stay subscribed.',
      'Record your casual Rounds.',
      'study them and improve',
      'Unlimited casual AI judging.',
      'Round analysis whenever you ask.',
      'No counters to watch.',
      'Human debate stays free',
      'try one AI-judged casual Round and one Round analysis, once each',
      'after Premium ends',
      'visibility rules',
    ].filter((line) => !text.includes(line)),
    expected: [],
  });
  assert({
    given: 'an informational pricing read',
    should:
      'send buying to billing and play to free play, with nothing to post, no count and no old price',
    actual: [
      hrefs(view).includes('/settings/billing'),
      hrefs(view).includes('/play'),
      text.includes('authorized to watch'),
      ['button', 'textbox', 'checkbox'].some((role) => view.count(role) > 0),
      /USD|\$20|Five bot debates|remaining|\bbots?\b/i.test(text),
    ],
    expected: [true, true, true, false, false],
  });
});

test('recording casual Rounds leads the offer, ahead of everything else it includes', () => {
  const text = renderAccessible(<PremiumPage />).textContent();
  const at = (line: string) => text.indexOf(line);
  assert({
    given: 'the Premium offer',
    should: 'state recording first, then analysis, AI judging and downloads',
    actual: [
      at('Record your casual Rounds.') >= 0,
      at('Record your casual Rounds.') < at('Round analysis whenever you ask.'),
      at('Record your casual Rounds.') < at('Unlimited casual AI judging.'),
      at('Record your casual Rounds.') < at('Download Recordings'),
    ],
    expected: [true, true, true, true],
  });
});

test('a viewer who already has Premium is told so and is not offered it', () => {
  const view = renderAccessible(<PremiumPage offer="holds" />);
  const text = view.textContent();
  assert({
    given: 'a viewer whose current plan is Premium',
    should:
      'say they have Premium, send them to billing to manage it, keep the terms, and show no Get Premium or launch price',
    actual: [
      text.includes('You have Premium.'),
      text.includes('Get Premium'),
      view.attribute('link', 'Manage billing', 'href'),
      text.includes('Record your casual Rounds.'),
      text.includes('Launch price'),
    ],
    expected: [true, false, '/settings/billing', true, false],
  });
});

test('Compare plans appears only once /pricing is open', () => {
  assert({
    given: 'the pricing page closed, then open',
    should: 'link to /pricing only when it is open',
    actual: [
      hrefs(renderAccessible(<PremiumPage />)).includes('/pricing'),
      hrefs(renderAccessible(<PremiumPage comparePlans />)).includes(
        '/pricing',
      ),
    ],
    expected: [false, true],
  });
});

test('a member whose checkout is not open is told so and sent nowhere to buy', () => {
  const view = renderAccessible(<PremiumPage offer="closed" />);
  const text = view.textContent();
  assert({
    given: 'a member with no Premium whose checkout is not open yet',
    should:
      'say checkout is not open, keep the terms, and offer no Get Premium or launch price',
    actual: [
      text.includes('Premium checkout isn’t open for your account yet.'),
      text.includes('Get Premium'),
      text.includes('Record your casual Rounds.'),
      text.includes('Launch price'),
    ],
    expected: [true, false, true, false],
  });
});

test('the terms say where cancelling happens', () => {
  assert({
    given: 'the public Premium terms',
    should: 'name Settings › Billing › Manage billing as the place to cancel',
    actual: renderAccessible(<PremiumPage />)
      .textContent()
      .includes('Cancel any time from Settings › Billing › Manage billing'),
    expected: true,
  });
});

test('a member whose last payment is still owed is sent to billing to pay it', () => {
  const view = renderAccessible(<PremiumPage offer="owed" />);
  assert({
    given: 'Premium ended with its renewal invoice still unpaid at Stripe',
    should: 'say the payment is owed and link to billing, with no Get Premium',
    actual: [
      view.textContent().includes('Your last Premium payment is still owed.'),
      view.attribute('link', 'Pay it in Billing', 'href'),
      view.textContent().includes('Get Premium'),
    ],
    expected: [true, '/settings/billing', false],
  });
});

test('what happens when Premium ends promises no ownership (LAUNCH-6.4)', () => {
  const text = renderAccessible(<PremiumPage />).textContent();
  assert({
    given: 'the Premium page',
    should:
      'say when Premium ends what stays readable, and never that debates stay yours',
    actual: [
      text.includes('When Premium ends'),
      text.includes('while its content is retained'),
      /stay yours/.test(text),
    ],
    expected: [true, true, false],
  });
});
