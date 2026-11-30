import { mock } from 'bun:test';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { renderAccessible } from '../../test-support/rendered/accessible';
import {
  billingView,
  noAction,
  plan,
  seatsView,
} from './club-view.test-support';

setupRitewayBun();
const navigation = await import('next/navigation');
mock.module('next/navigation', () => ({
  ...navigation,
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
}));
const { ClubBillingPage } = await import('./billing-page');
const { seatChangeSummary } = await import('./change-seats-form');

const render = (
  view = billingView,
  seating = seatsView,
  notice?: 'purchase-pending',
) =>
  renderAccessible(
    <ClubBillingPage
      view={view}
      seating={seating}
      action={noAction}
      now="2026-11-16T00:00:00.000Z"
      {...(notice ? { notice } : {})}
    />,
  );

test('an active plan shows its total, seats, next invoice, invoices and the portal', () => {
  const view = render();
  const text = view.textContent();
  const posts = (button: string) =>
    view.get('button', button).closest('form')?.getAttribute('action');
  assert({
    given: 'a 14-seat plan renewing on 1 Dec',
    should:
      'show the plan, the change-seats form, the invoices and portal posts',
    actual: [
      text.includes('$140 a month'),
      text.includes('14 × $10'),
      text.includes('8, with 2 invited'),
      text.includes('1 Dec 2026 · $140.00'),
      view.has('form', 'Change seats'),
      text.includes('so the lowest without giving up a seat is 10'),
      text.includes('Seats added, prorated'),
      text.includes('$11.61'),
      [
        posts('Manage payment'),
        posts('Download invoices'),
        posts('Cancel the club'),
      ].every(
        (action) =>
          action === '/api/clubs/cccccccccccccccccccccccc/billing/portal',
      ),
      view.has('heading', 'Cancel the club', { level: 2 }),
      text.includes('Seats stay Premium until 1 Dec 2026'),
      text.includes('4242'),
    ],
    expected: [
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      false,
    ],
  });
});

test('a seat increase estimates the proration now; a decrease says no credit', () => {
  const now = '2026-11-16T00:00:00.000Z';
  assert({
    given: 'two more seats halfway through a 30-day period, and two fewer',
    should: 'estimate about $10.00 now and the next invoice, or no credit',
    actual: [
      seatChangeSummary({ plan, target: 16, now }),
      seatChangeSummary({ plan, target: 12, now }),
    ],
    expected: [
      'From today: 16 seats, $160 a month. You pay about $10.00 now for the 2 new seats for the rest of this period. Your 1 Dec 2026 invoice is $160.00.',
      'From today: 12 seats, $120 a month. Fewer seats take effect now, with no credit for the rest of this month.',
    ],
  });
});

test('below the seats in use the form asks exactly who gives up a seat', () => {
  // A plan cut to 8 outside Daisy while 10 seats are in use.
  const cut = { ...plan, seatCount: 8, monthlyTotalMinor: 8000 };
  const view = render(
    { ...billingView, plan: cut },
    { ...seatsView, plan: cut },
  );
  const giveUp = view.within('group', 'Choose 2 seats to give up');
  assert({
    given: 'a plan whose seat count is under the seats in use',
    should:
      'list the holders and invitations to choose from, with the end-of-day consequence',
    actual: [
      giveUp.count('checkbox'),
      giveUp.attribute('checkbox', 'Sam Rivera', 'name'),
      giveUp.attribute('checkbox', 'rosa.j@lakeside.edu (invited)', 'name'),
      giveUp
        .textContent()
        .includes('drop to the free plan at the end of today (UTC)'),
    ],
    expected: [10, 'releaseSeat', 'releaseInvitation', true],
  });
});

test('before a first payment the club goes to Checkout at the seats it chose; a return confirms itself (LAUNCH-19.3, LAUNCH-19.4)', () => {
  const none = {
    ...plan,
    state: 'none' as const,
    seatCount: 0,
    seatsUsed: 0,
    lowestSeatCount: 1,
    chosenSeatCount: 6,
    monthlyTotalMinor: 0,
    renewsAt: null,
  };
  const page = (
    over: Partial<typeof none> | { state: 'starting' },
    returned: boolean,
    purchaseAvailable = true,
  ) => {
    const shown = { ...none, ...over };
    return renderAccessible(
      <ClubBillingPage
        view={{
          ...billingView,
          plan: shown,
          invoices: [],
          portalAvailable: false,
          purchaseAvailable,
        }}
        seating={{ ...seatsView, plan: shown, seats: [], invitations: [] }}
        returned={returned}
        action={noAction}
        now="2026-11-16T00:00:00.000Z"
      />,
    );
  };
  const unpaid = page({}, false);
  assert({
    given: 'an unpaid club whose last Checkout chose 6 seats',
    should:
      'offer Checkout again at 6 seats, never a seat change, and no $0 tab',
    actual: [
      unpaid
        .get('button', 'Continue to checkout')
        .closest('form')
        ?.getAttribute('action'),
      (unpaid.get('spinbutton', 'Seats') as HTMLInputElement).defaultValue,
      unpaid.textContent().includes('Change seats'),
      unpaid.textContent().includes('Billing · $0'),
    ],
    expected: [
      '/api/clubs/cccccccccccccccccccccccc/billing/checkout',
      '6',
      false,
      false,
    ],
  });
  const returned = page({}, true);
  const starting = page({ state: 'starting' }, false);
  assert({
    given:
      'a return from Checkout, and a plan whose first invoice is unverified',
    should:
      'say the purchase is being checked, re-read itself, and offer no second Checkout',
    actual: [returned, starting].map((view) => [
      view.text('status').includes('Your purchase is being checked.'),
      view.textContent().includes('Continue to checkout'),
    ]),
    expected: [
      [true, false],
      [true, false],
    ],
  });
  assert({
    given: 'an unpaid club where Club seats cannot be bought',
    should: 'say so plainly rather than show nothing',
    actual: page({}, false, false)
      .textContent()
      .includes('Club seats cannot be bought right now.'),
    expected: true,
  });
  assert({
    given: 'the purchase-pending notice',
    should: 'show its fixed sentence',
    actual: render(billingView, seatsView, 'purchase-pending')
      .text('status')
      .includes('Your purchase is being checked.'),
    expected: true,
  });
});

test('a paid club lets its waiting manager in, and hides what only a member can change (ADR 0974)', () => {
  const page = (waiting: boolean) =>
    renderAccessible(
      <ClubBillingPage
        view={billingView}
        seating={seatsView}
        action={noAction}
        now="2026-11-16T00:00:00.000Z"
        waiting={waiting}
      />,
    );
  const waiting = page(true);
  const admitted = page(false);
  assert({
    given: 'the manager of a paid club, waiting at the gate and then admitted',
    should:
      'offer Enter Daisy (posting to the club admission) only while waiting, and Change seats only once admitted',
    actual: [
      waiting
        .get('button', 'Enter Daisy')
        .closest('form')
        ?.getAttribute('action'),
      waiting.textContent().includes('Change seats'),
      admitted.has('button', 'Enter Daisy'),
      admitted.textContent().includes('Change seats'),
    ],
    expected: [
      '/api/clubs/cccccccccccccccccccccccc/admission',
      false,
      false,
      true,
    ],
  });
});

test('a pending-purchase notice never stops a starting plan from confirming itself', () => {
  const starting = { ...plan, state: 'starting' as const };
  const view = renderAccessible(
    <ClubBillingPage
      view={{ ...billingView, plan: starting, invoices: [] }}
      seating={{ ...seatsView, plan: starting }}
      action={noAction}
      now="2026-11-16T00:00:00.000Z"
      notice="purchase-pending"
    />,
  );
  assert({
    given:
      'a retried Checkout answered purchase-pending while the plan is starting',
    should:
      'show the self-confirming notice once, which re-reads the page, and no second Checkout',
    actual: [
      view.all('status').length,
      view.text('status').includes('Your purchase is being checked.'),
      view.textContent().includes('Continue to checkout'),
    ],
    expected: [1, true, false],
  });
});
