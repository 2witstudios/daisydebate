import { mock } from 'bun:test';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { renderAccessible } from '../../test-support/rendered/accessible';
import type { BillingSettings } from '../../features/billing/settings-view';
setupRitewayBun();
const navigation = await import('next/navigation');
mock.module('next/navigation', () => ({
  ...navigation,
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
}));
const { BillingSettingsPage } = await import('./settings-page');
const settings = {
  plan: 'free',
  checkoutAvailable: false,
  manageAvailable: true,
} as const satisfies BillingSettings;
const endsAt = '2026-12-17T00:00:00.000Z';
const premium = {
  plan: 'premium',
  renewsAt: endsAt,
  priceMinor: 2000,
  manageAvailable: true,
} as const satisfies BillingSettings;
const cancelled = {
  plan: 'cancelled',
  endsAt,
  priceMinor: 2000,
  manageAvailable: true,
} as const satisfies BillingSettings;
const render = renderAccessible;
const words = (node: Parameters<typeof renderAccessible>[0]) =>
  render(node).textContent();
/** The native form a submit button posts. */
const formOf = (view: ReturnType<typeof render>, button: string) =>
  view.get('button', button).closest('form');

test('billing never shows a usage counter or the old Explore Premium link', () => {
  const pages = [
    settings,
    premium,
    cancelled,
    { ...settings, checkoutAvailable: true },
  ].map((value) => words(<BillingSettingsPage settings={value} />));
  assert({
    given: 'free, paying, cancelled and purchasable accounts',
    should:
      'show no Bot debates panel, no remaining count and no Explore Premium',
    actual: pages.map((text) =>
      /Bot debates|remaining|Explore Premium|\d+ of \d+/.test(text),
    ),
    expected: [false, false, false, false],
  });
});

test('paying yourself shows the price, the renewal date and management', () => {
  const view = render(<BillingSettingsPage settings={premium} />);
  const portal = formOf(view, 'Manage billing or cancel');
  assert({
    given: 'a $20 subscriber renewing on 17 Dec 2026',
    should: 'show the price, the date and a native portal post with terms',
    actual: [
      view.has('heading', 'Daisy Premium'),
      view.textContent().includes('$20/month'),
      view.textContent().includes('Renews 17 Dec 2026.'),
      [portal?.getAttribute('action'), portal?.getAttribute('method')],
      view.attribute('link', 'Premium features and terms', 'href'),
    ],
    expected: [true, true, true, ['/api/billing/portal', 'post'], '/premium'],
  });
});

test('a grandfathered subscriber sees their own price', () => {
  assert({
    given: 'a subscriber who kept the $10 price',
    should: 'show $10/month, not the new price',
    actual: words(
      <BillingSettingsPage settings={{ ...premium, priceMinor: 1000 }} />,
    ).includes('$10/month'),
    expected: true,
  });
});

test('cancelled shows when Premium ends and offers to keep it', () => {
  const view = render(<BillingSettingsPage settings={cancelled} />);
  const text = view.textContent();
  assert({
    given: 'renewal turned off with paid access through 17 Dec 2026',
    should:
      'say so, say what stays readable without promising ownership (LAUNCH-6.4), and offer Keep Premium and Manage billing',
    actual: [
      view.has('heading', 'Daisy Premium · cancelled'),
      text.includes('Renewal is off. Premium stays on until 17 Dec 2026'),
      text.includes(
        'After that, a Round analysis you already have stays readable while Daisy keeps it',
      ),
      /stay yours/.test(text),
      view.has('button', 'Keep Premium'),
      view.has('button', 'Manage billing'),
    ],
    expected: [true, true, true, false, true, true],
  });
});

test('a club seat has nothing to manage', () => {
  const view = render(
    <BillingSettingsPage
      settings={{
        plan: 'club-seat',
        club: { name: 'Northside Debate Club', manager: 'Ms. R. Okafor' },
      }}
    />,
  );
  const text = view.textContent();
  assert({
    given: 'Premium paid by a club',
    should: 'name the club and coach and offer no billing management',
    actual: [
      text.includes('Seat from Northside Debate Club'),
      text.includes('Coach: Ms. R. Okafor'),
      text.includes('nothing to manage here'),
      text.includes('Manage billing'),
      view.count('button'),
    ],
    expected: [true, true, true, false, 0],
  });
});

test('the checkout return confirms only from current Premium evidence', () => {
  const confirmedView = render(
    <BillingSettingsPage settings={premium} returned />,
  );
  const confirmed = confirmedView.textContent();
  const confirmation = [
    confirmedView.within('status').has('heading', 'You have Premium'),
    confirmedView.attribute('link', 'Play a debate', 'href'),
    /\bbots?\b/i.test(confirmed),
  ];
  const pendingView = render(
    <BillingSettingsPage settings={settings} returned />,
  );
  const pending = pendingView.textContent();
  const pendingStatus = pendingView.text('status');
  assert({
    given: 'a return with Premium evidence, and a return still unpaid',
    should:
      'show You have Premium with the price and date and no bot debates, or the pending notice',
    actual: [
      confirmation,
      confirmed.includes('Payment confirmed. $20/month, renewing 17 Dec 2026.'),
      pending.includes('You have Premium'),
      pendingStatus.includes('Your purchase is being checked.'),
    ],
    expected: [[true, '/play', false], true, false, true],
  });
});

test('purchase return claims cannot render confirmed Premium or leak into page copy', () => {
  const view = render(
    <BillingSettingsPage settings={settings} notice="cs_test_claimed_paid" />,
  );
  assert({
    given: 'an unrecognized notice and unpaid current server evidence',
    should: 'retain Free account and ignore the supplied claim',
    actual: [
      view.has('heading', 'Free account'),
      view.textContent().includes('cs_test_claimed_paid'),
      view.textContent().includes('Daisy Premium'),
    ],
    expected: [true, false, false],
  });
});

test('released purchases are plain POST forms at the launch price, kept while subscribed', () => {
  const checkout = render(
    <BillingSettingsPage settings={{ ...settings, checkoutAvailable: true }} />,
  );
  const purchase = formOf(checkout, 'Get Premium · $10/month');
  const checkoutFields = [
    purchase?.getAttribute('action'),
    purchase?.getAttribute('method'),
    // Every field the page posts: no input carries payment authority.
    checkout
      .all('button')
      .flatMap((button) => [
        ...(button.closest('form')?.querySelectorAll('input') ?? []),
      ]).length,
  ];
  const failed = render(<BillingSettingsPage settings={null} />);
  assert({
    given: 'an available purchase or a failed billing read',
    should:
      'use a native post at $10/month without hidden payment authority, say the launch price is kept (DEC-514), and show the failed read honestly',
    actual: [
      checkoutFields,
      checkout
        .textContent()
        .includes('Launch price, yours for as long as you stay subscribed.'),
      failed.has('heading', 'Billing unavailable'),
    ],
    expected: [['/api/billing/checkout', 'post', 0], true, true],
  });
});

test('beta-granted Premium has nothing to pay and no checkout', () => {
  const text = words(
    <BillingSettingsPage
      settings={{ plan: 'granted', manageAvailable: true }}
    />,
  );
  assert({
    given: 'Premium from beta access',
    should: 'say it is included and offer no purchase or counter',
    actual: [
      text.includes('Daisy Premium'),
      text.includes('included with your beta access'),
      text.includes('Get Premium'),
      text.includes('Free account'),
    ],
    expected: [true, true, false, false],
  });
});

test('the confirmation reads as one sentence whether or not the price is known yet', () => {
  const confirm = (priceMinor: number | null) =>
    words(
      <BillingSettingsPage settings={{ ...premium, priceMinor }} returned />,
    );
  assert({
    given: 'a confirmed return with no price yet',
    should: 'never print a stray comma or double full stop',
    actual: [
      confirm(null).includes(
        'Payment confirmed. Renewing 17 Dec 2026. A receipt',
      ),
      /\.,|\.\./.test(confirm(null)),
    ],
    expected: [true, false],
  });
});

test('a failed renewal says the payment failed, when Premium ends and how to fix it', () => {
  const view = render(
    <BillingSettingsPage
      settings={{
        plan: 'payment-due',
        graceEndsAt: '2026-12-24T00:00:00.000Z',
        priceMinor: 1000,
        manageAvailable: true,
      }}
    />,
  );
  const portal = formOf(view, 'Update payment method');
  assert({
    given: 'a renewal that failed, in grace until 24 Dec 2026',
    should:
      'say the payment did not go through, the date Premium ends, and post to the Portal to update the card',
    actual: [
      view.has('heading', 'Your last payment didn’t go through'),
      view
        .textContent()
        .includes(
          'Premium stays on until 24 Dec 2026. Update your card in Manage billing before then to keep it.',
        ),
      portal?.getAttribute('action'),
    ],
    expected: [true, true, '/api/billing/portal'],
  });
});

test('ended Premium says it ended and when, and offers it again only where checkout is open', () => {
  const ended = (endedAt: string | null, checkoutAvailable: boolean) =>
    render(
      <BillingSettingsPage
        settings={{
          plan: 'ended',
          endedAt,
          owed: false,
          checkoutAvailable,
          manageAvailable: true,
        }}
      />,
    );
  const dated = ended('2026-12-17T00:00:00.000Z', true);
  const undated = ended(null, false);
  assert({
    given:
      'Premium that ended on 17 Dec 2026 with checkout open, and one ended at an unrecorded instant with checkout closed',
    should:
      'say it ended (with the date when known), keep the work theirs, and offer Get Premium only when open',
    actual: [
      dated.has('heading', 'Your Premium has ended'),
      dated
        .textContent()
        .includes('Premium ended on 17 Dec 2026. This is a free account now.'),
      dated.has('button', 'Get Premium · $10/month'),
      undated.textContent().includes('This is a free account now.'),
      undated.textContent().includes('Premium ended on'),
      undated.has('button', 'Get Premium · $10/month'),
      undated.has('button', 'Manage billing'),
    ],
    expected: [true, true, true, true, false, false, true],
  });
});

test('a return before the purchase settles keeps reading, never confirming from the URL', () => {
  const view = render(<BillingSettingsPage settings={settings} returned />);
  assert({
    given: 'a Checkout return whose purchase is not paid yet',
    should:
      'announce the check once, show the free account, and not confirm Premium',
    actual: [
      view.all('status').length,
      view.text('status').includes('Your purchase is being checked.'),
      view.has('heading', 'Free account'),
      view.textContent().includes('You have Premium'),
    ],
    expected: [1, true, true, false],
  });
});

test('a renewal in progress says the month ended and Stripe is taking the next payment', () => {
  const view = render(
    <BillingSettingsPage
      settings={{
        plan: 'renewing',
        periodEndedAt: endsAt,
        priceMinor: 1000,
        manageAvailable: true,
      }}
    />,
  );
  assert({
    given: 'a period that ended on 17 Dec 2026 with Stripe collecting the next',
    should: 'say so without a past renewal date, and keep the Portal',
    actual: [
      view.has('heading', 'Daisy Premium · renewing'),
      view
        .textContent()
        .includes(
          'Your month ended on 17 Dec 2026. Stripe is taking the payment for the next one',
        ),
      view.textContent().includes('Renews'),
      /up to an hour|within/.test(view.textContent()),
      view.has('button', 'Manage billing or cancel'),
    ],
    expected: [true, true, false, false, true],
  });
});

test('ended Premium with its last invoice still owed points to paying it, not to a new Checkout', () => {
  const view = render(
    <BillingSettingsPage
      settings={{
        plan: 'ended',
        endedAt: endsAt,
        owed: true,
        checkoutAvailable: false,
        manageAvailable: true,
      }}
    />,
  );
  assert({
    given: 'Premium ended after grace with the renewal invoice still unpaid',
    should:
      'say the last payment is owed and offer Manage billing, with no Get Premium',
    actual: [
      view
        .textContent()
        .includes('Your last payment is still owed. Pay it in Manage billing'),
      view.has('button', 'Manage billing'),
      view.textContent().includes('Get Premium'),
    ],
    expected: [true, true, false],
  });
});
