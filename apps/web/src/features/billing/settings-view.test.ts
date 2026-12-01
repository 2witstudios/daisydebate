import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  billingSettingsView,
  canBuyPremium,
  holdsPremium,
  type BillingSettings,
  type BillingSettingsSource,
} from './settings-view';
import type { SubscriptionEvidence } from '@daisy/protocol/billing';
setupRitewayBun();
const source: BillingSettingsSource = {
  now: '2026-11-06T00:00:00.000Z',
  evidence: null,
  hasCustomer: true,
  purchaseAllowed: true,
  granted: false,
  renewalOff: false,
  amountMinor: null,
  endedAt: null,
  seat: null,
};
test('dark purchase release preserves billing management and shows no counter', () => {
  const view = billingSettingsView({
    source,
    configured: true,
    purchaseVisible: false,
  });
  assert({
    given: 'a retained customer and a dark new-purchase gate',
    should: 'keep management available and carry no usage at all',
    actual: view,
    expected: {
      plan: 'free',
      checkoutAvailable: false,
      manageAvailable: true,
    },
  });
});
test('unconfigured billing offers no vendor action', () => {
  assert({
    given: 'billing unconfigured with a visible purchase release',
    should: 'offer neither checkout nor management',
    actual: billingSettingsView({
      source,
      configured: false,
      purchaseVisible: true,
    }),
    expected: {
      plan: 'free',
      checkoutAvailable: false,
      manageAvailable: false,
    },
  });
});

test('paid access ends at its verified period end; an active renewing plan reads as renewing until Stripe is observed, for at most seven days', () => {
  const endsAt = '2026-12-01T00:00:00.000Z';
  const paid = {
    ...source,
    purchaseAllowed: false,
    evidence: {
      lifecycle: 'active' as const,
      settlement: {
        kind: 'paid' as const,
        invoiceId: 'in_paid',
        period: {
          subscriptionId: 'sub_owned',
          startsAt: '2026-11-01T00:00:00.000Z',
          endsAt,
        },
      },
    },
  };
  const before = billingSettingsView({
    source: paid,
    configured: true,
    purchaseVisible: false,
  });
  const at = (now: string, renewalOff = false) =>
    billingSettingsView({
      source: { ...paid, now, renewalOff },
      configured: true,
      purchaseVisible: false,
    });
  assert({
    given:
      'verified payment before its end, at its end before the renewal is observed by Daisy, seven days on, and at its end with renewal off',
    should:
      'show it renewing on its paid end, then renewing (Stripe renews it), then ended at the paid end, and ended at once when renewal was off',
    actual: [
      before,
      at(endsAt),
      at('2026-12-08T00:00:00.000Z'),
      at(endsAt, true),
    ],
    expected: [
      {
        plan: 'premium',
        renewsAt: endsAt,
        priceMinor: null,
        manageAvailable: true,
      },
      {
        plan: 'renewing',
        periodEndedAt: endsAt,
        priceMinor: null,
        manageAvailable: true,
      },
      {
        plan: 'ended',
        endedAt: endsAt,
        owed: false,
        checkoutAvailable: false,
        manageAvailable: true,
      },
      {
        plan: 'ended',
        endedAt: endsAt,
        owed: false,
        checkoutAvailable: false,
        manageAvailable: true,
      },
    ],
  });
});

test('paying yourself, cancelled and grandfathered show their own price and state', () => {
  const endsAt = '2026-12-17T00:00:00.000Z';
  const paid: BillingSettingsSource = {
    ...source,
    now: '2026-11-20T00:00:00.000Z',
    purchaseAllowed: false,
    amountMinor: 2000,
    evidence: {
      lifecycle: 'active',
      settlement: {
        kind: 'paid',
        invoiceId: 'in_paid',
        period: {
          subscriptionId: 'sub_owned',
          startsAt: '2026-11-17T00:00:00.000Z',
          endsAt,
        },
      },
    },
  };
  const view = (over: Partial<BillingSettingsSource>) =>
    billingSettingsView({
      source: { ...paid, ...over },
      configured: true,
      purchaseVisible: true,
    });
  assert({
    given:
      'a $20 subscriber renewing, the same with renewal off, and a grandfathered $10 subscriber',
    should:
      'show premium, cancelled through the paid end, and each subscriber their own price',
    actual: [view({}), view({ renewalOff: true }), view({ amountMinor: 1000 })],
    expected: [
      {
        plan: 'premium',
        renewsAt: endsAt,
        priceMinor: 2000,
        manageAvailable: true,
      },
      {
        plan: 'cancelled',
        endsAt,
        priceMinor: 2000,
        manageAvailable: true,
      },
      {
        plan: 'premium',
        renewsAt: endsAt,
        priceMinor: 1000,
        manageAvailable: true,
      },
    ],
  });
});

test('a beta-granted account reads as Premium with nothing to buy', () => {
  const view = billingSettingsView({
    source: { ...source, granted: true },
    configured: true,
    purchaseVisible: true,
  });
  assert({
    given: 'a current beta grant of Premium and no subscription',
    should: 'show the granted plan and offer no checkout',
    actual: view,
    expected: { plan: 'granted', manageAvailable: true },
  });
});

test('a current Club seat shows Premium through the club; paying for Premium yourself shows your own plan', () => {
  const seat = { name: 'Northside Debate Club', manager: 'Ms. R. Okafor' };
  const seated = billingSettingsView({
    // The club read also carries its id; the panel shows only these two.
    source: { ...source, seat: { ...seat, id: 'c'.repeat(24) } },
    configured: true,
    purchaseVisible: true,
  });
  assert({
    given: 'a seat holder with no subscription of their own',
    should: 'show the club seat, name the club, and offer no checkout',
    actual: seated,
    expected: { plan: 'club-seat', club: seat },
  });
  const own = billingSettingsView({
    source: {
      ...source,
      seat: { ...seat, id: 'c'.repeat(24) },
      amountMinor: 2000,
      evidence: {
        lifecycle: 'active',
        settlement: {
          kind: 'paid',
          invoiceId: 'in_fixture',
          period: {
            subscriptionId: 'a'.repeat(24),
            startsAt: '2026-11-01T00:00:00.000Z',
            endsAt: '2026-12-01T00:00:00.000Z',
          },
        },
      },
    },
    configured: true,
    purchaseVisible: true,
  });
  assert({
    given: 'a seat holder who also pays for Premium',
    should: 'show their own Premium, which stays until they cancel it',
    actual: own.plan,
    expected: 'premium',
  });
});

test('a viewer holds Premium on every plan but free and ended, and never when the plan is unread', () => {
  const at = '2026-12-01T00:00:00.000Z';
  const plans: readonly BillingSettings[] = [
    { plan: 'free', checkoutAvailable: true, manageAvailable: false },
    {
      plan: 'ended',
      endedAt: at,
      owed: false,
      checkoutAvailable: true,
      manageAvailable: true,
    },
    { plan: 'granted', manageAvailable: false },
    {
      plan: 'renewing',
      periodEndedAt: at,
      priceMinor: 1000,
      manageAvailable: true,
    },
    { plan: 'premium', renewsAt: at, priceMinor: 1000, manageAvailable: true },
    { plan: 'cancelled', endsAt: at, priceMinor: 1000, manageAvailable: true },
    {
      plan: 'payment-due',
      graceEndsAt: at,
      priceMinor: 1000,
      manageAvailable: true,
    },
    { plan: 'club-seat', club: { name: 'Club', manager: 'Coach' } },
  ];
  assert({
    given: 'each plan the billing page can show, then no settings at all',
    should:
      'hold Premium on all but free and ended, and not when nothing was read',
    actual: [...plans.map(holdsPremium), holdsPremium(null)],
    expected: [false, false, true, true, true, true, true, true, false],
  });
  assert({
    given: 'the same plans',
    should: 'offer a new Checkout only to free or ended with checkout open',
    actual: plans.map(canBuyPremium),
    expected: [true, true, false, false, false, false, false, false],
  });
});

const failedRenewal: BillingSettingsSource = {
  ...source,
  now: '2026-12-03T00:00:00.000Z',
  purchaseAllowed: false,
  amountMinor: 1000,
  evidence: {
    lifecycle: 'past_due',
    settlement: {
      kind: 'renewal_failed',
      previous: {
        invoiceId: 'in_paid',
        period: {
          subscriptionId: 'sub_owned',
          startsAt: '2026-11-01T00:00:00.000Z',
          endsAt: '2026-12-01T00:00:00.000Z',
        },
      },
      invoiceId: 'in_failed',
      period: {
        subscriptionId: 'sub_owned',
        startsAt: '2026-12-01T00:00:00.000Z',
        endsAt: '2027-01-01T00:00:00.000Z',
      },
    },
  },
};

test('a failed renewal is payment due until grace ends, then Premium ended at grace end', () => {
  const view = (now: string) =>
    billingSettingsView({
      source: { ...failedRenewal, now, purchaseAllowed: true },
      configured: true,
      purchaseVisible: true,
    });
  assert({
    given: 'a failed renewal two days in, then at the end of its seven days',
    should: 'show payment due until grace ends, then ended at that instant',
    actual: [
      view('2026-12-03T00:00:00.000Z'),
      view('2026-12-08T00:00:00.000Z'),
    ],
    expected: [
      {
        plan: 'payment-due',
        graceEndsAt: '2026-12-08T00:00:00.000Z',
        priceMinor: 1000,
        manageAvailable: true,
      },
      {
        plan: 'ended',
        endedAt: '2026-12-08T00:00:00.000Z',
        owed: true,
        checkoutAvailable: true,
        manageAvailable: true,
      },
    ],
  });
});

test('Premium Stripe ended is dated at its end, or when its access ran out if that came first', () => {
  const paidPeriod = {
    subscriptionId: 'sub_owned',
    startsAt: '2026-11-01T00:00:00.000Z',
    endsAt: '2026-12-01T00:00:00.000Z',
  };
  const closed = (
    settlement: SubscriptionEvidence['settlement'],
    endedAt: string | null,
    now: string,
  ) =>
    billingSettingsView({
      source: {
        ...source,
        now,
        endedAt,
        evidence: { lifecycle: 'canceled', settlement },
      },
      configured: true,
      purchaseVisible: false,
    });
  const paid = {
    kind: 'paid' as const,
    invoiceId: 'in_paid',
    period: paidPeriod,
  };
  const failed = failedRenewal.evidence!.settlement;
  const ended = (endedAt: string | null) => ({
    plan: 'ended',
    endedAt,
    owed: false,
    checkoutAvailable: false,
    manageAvailable: true,
  });
  assert({
    given:
      'cancelled at period end, cancelled at once mid-period, a failed renewal cancelled by Stripe after its grace and one within it, and no recorded end read after and before its paid period ran out',
    should:
      'date each at the earlier of Stripe ending it and its access running out, and leave it undated only while that instant is unknown',
    actual: [
      closed(paid, paidPeriod.endsAt, '2026-12-02T00:00:00.000Z'),
      closed(paid, '2026-11-15T00:00:00.000Z', '2026-11-16T00:00:00.000Z'),
      closed(failed, '2026-12-20T00:00:00.000Z', '2026-12-21T00:00:00.000Z'),
      closed(failed, '2026-12-04T00:00:00.000Z', '2026-12-05T00:00:00.000Z'),
      closed(paid, null, '2026-12-02T00:00:00.000Z'),
      closed(paid, null, '2026-11-15T00:00:00.000Z'),
    ],
    expected: [
      ended(paidPeriod.endsAt),
      ended('2026-11-15T00:00:00.000Z'),
      ended('2026-12-08T00:00:00.000Z'),
      ended('2026-12-04T00:00:00.000Z'),
      ended(paidPeriod.endsAt),
      ended(null),
    ],
  });
});

test('an unpaid subscription, which Stripe never ends, is dated when its grace ran out, and owed', () => {
  const unpaid = (now: string) =>
    billingSettingsView({
      source: {
        ...failedRenewal,
        now,
        purchaseAllowed: false,
        endedAt: null,
        evidence: { ...failedRenewal.evidence!, lifecycle: 'unpaid' },
      },
      configured: true,
      purchaseVisible: true,
    });
  assert({
    given:
      'a failed renewal paid through 1 Dec that Stripe marked unpaid, read on 20 Dec',
    should:
      'say Premium ended when its grace ran out on 8 Dec, with the invoice owed',
    actual: unpaid('2026-12-20T00:00:00.000Z'),
    expected: {
      plan: 'ended',
      endedAt: '2026-12-08T00:00:00.000Z',
      owed: true,
      checkoutAvailable: false,
      manageAvailable: true,
    },
  });
});

test('a beta grant or club seat outranks an ended subscription of your own', () => {
  const ended = { ...failedRenewal, now: '2026-12-09T00:00:00.000Z' };
  const seat = { name: 'Northside Debate Club', manager: 'Ms. R. Okafor' };
  const view = (over: Partial<BillingSettingsSource>) =>
    billingSettingsView({
      source: { ...ended, ...over },
      configured: true,
      purchaseVisible: true,
    }).plan;
  assert({
    given: 'an ended subscription with a beta grant, then with a club seat',
    should: 'show the Premium the member still holds',
    actual: [
      view({ granted: true }),
      view({ seat: { ...seat, id: 'c'.repeat(24) } }),
    ],
    expected: ['granted', 'club-seat'],
  });
});

test('a renewal Stripe has not collected yet reads as renewing, not ended', () => {
  const settlement = failedRenewal.evidence!.settlement;
  const view = billingSettingsView({
    source: {
      ...failedRenewal,
      now: '2026-12-01T00:30:00.000Z',
      evidence: {
        lifecycle: 'active',
        settlement:
          settlement.kind === 'renewal_failed'
            ? { ...settlement, kind: 'renewal_due' }
            : settlement,
      },
    },
    configured: true,
    purchaseVisible: true,
  });
  assert({
    given:
      'half an hour into the draft hour of a renewal Stripe has not collected',
    should:
      'show the renewal in progress since the paid-through instant, with the Portal',
    actual: view,
    expected: {
      plan: 'renewing',
      periodEndedAt: '2026-12-01T00:00:00.000Z',
      priceMinor: 1000,
      manageAvailable: true,
    },
  });
});
