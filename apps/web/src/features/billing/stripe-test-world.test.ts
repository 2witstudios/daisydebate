import { assert, setupRitewayBun, test } from 'riteway/bun';
import { instantMs } from '@daisy/clock';
import type { BillingConfig } from '@daisy/config';
import { purchaseIdempotencyKey, type Purchase } from '@daisy/protocol/billing';
import { purchase as fixturePurchase } from './checkout.test-support';
import {
  checkoutParameters,
  normalizeCheckoutSession,
} from './checkout-session';
import { stripeCheckoutPort } from './checkout-vendor';
import { discoverCheckout } from './checkout-discovery';
import { createPortalSession, stripePortalPort } from './portal-session';
import {
  readClubSubscriptionObservation,
  readSubscriptionObservation,
  stripeSubscriptionReadPort,
} from './subscription-reader';
import { stripeClubPlanPort } from './club-billing';
import { stripeCleanupPort } from './cleanup-vendor';
import { readCleanupInvoiceIdentity } from './cleanup-invoice-identity';
import { stripeInvoicePassReadPort } from './invoice-pass-vendor';
import {
  createClosurePaymentReader,
  stripeClosurePaymentReadPort,
} from './closure-payment-reader';
import { stripeRefundPort } from './refund-vendor';
import { verifyBillingWebhook } from './webhook-verification';
import { createBillingStripe } from './stripe-client';
import {
  createStripeTestWorld,
  stripeWorldConfig,
} from './stripe-test-world.test-support';

setupRitewayBun();

const startMs = instantMs('2026-11-05T00:00:02.000Z');
const periodMs = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const billing: BillingConfig = {
  kind: 'stripe',
  mode: 'test',
  secretKey: stripeWorldConfig.secretKey,
  webhookSecret: stripeWorldConfig.webhookSecret,
  premiumPriceId: stripeWorldConfig.premiumPriceId,
  portalConfigurationId: stripeWorldConfig.portalConfigurationId,
  hostEventPrices: null,
  club: {
    seatPriceId: stripeWorldConfig.clubSeatPriceId,
    portalConfigurationId: stripeWorldConfig.clubPortalConfigurationId,
  },
};
const purchase: Purchase = {
  ...fixturePurchase,
  priceId: stripeWorldConfig.premiumPriceId,
};
/** A club's Checkout for three seats (ADR 0148). */
const clubPurchase: Purchase = {
  ...fixturePurchase,
  owner: { kind: 'organization', organizationId: 'o'.repeat(24) },
  quantity: 3,
  priceId: stripeWorldConfig.clubSeatPriceId,
};

type Delivery = {
  readonly body: Uint8Array;
  readonly signature: string;
  readonly receivedAt: number;
};

function setup() {
  let atMs = startMs;
  let count = 0;
  const deliveries: Delivery[] = [];
  const clock = { now: () => iso(atMs) };
  const world = createStripeTestWorld({
    clock,
    ids: () => `w${++count}`,
    periodMs,
    deliver: async (request) => {
      deliveries.push({
        body: new Uint8Array(await request.arrayBuffer()),
        signature: request.headers.get('stripe-signature') ?? '',
        receivedAt: atMs,
      });
      return new Response(null, { status: 204 });
    },
  });
  const sdk = createBillingStripe(billing, world.fetch)!;
  return {
    world,
    sdk,
    clock,
    deliveries,
    advance: (ms: number) => {
      atMs += ms;
    },
    at: () => atMs,
  };
}

async function checkout(context: ReturnType<typeof setup>) {
  const port = stripeCheckoutPort(context.sdk);
  const created = await port.create(
    checkoutParameters(purchase),
    purchaseIdempotencyKey(purchase),
  );
  const sessionId = (created as { id: string }).id;
  return { port, created, sessionId };
}

/** Pays a fresh Checkout and names the subscription Daisy would hold. */
async function subscribed(context: ReturnType<typeof setup>) {
  const { sessionId } = await checkout(context);
  await context.world.pay(sessionId);
  const session = await context.sdk.checkout.sessions.retrieve(sessionId);
  const customerId = session.customer as string;
  const identity = {
    subscriptionId: 'a'.repeat(24),
    vendorSubscriptionId: context.world.subscriptionOf(customerId)!,
    customerId,
    priceId: stripeWorldConfig.premiumPriceId,
    mode: 'test' as const,
  };
  return { customerId, identity };
}

const types = (events: readonly { readonly type: string }[]) =>
  events.map((event) => event.type);

test('Checkout through the real SDK', async () => {
  const context = setup();
  const { port, created, sessionId } = await checkout(context);
  const url = `https://checkout.stripe.com/c/pay/${sessionId}`;
  const parameters = checkoutParameters(purchase);

  assert({
    given: 'a Checkout Session the world created for a purchase',
    should: 'pass Daisy as the open offer on sale, with its hosted URL',
    actual: normalizeCheckoutSession(purchase, created, 'current'),
    expected: {
      kind: 'observed',
      session: { kind: 'open', id: sessionId, customerId: null },
      url,
    },
  });

  const replayed = await port.create(
    parameters,
    purchaseIdempotencyKey(purchase),
  );
  assert({
    given: 'the same create replayed under its idempotency key',
    should: 'return the same session',
    actual: (replayed as { id: string }).id,
    expected: sessionId,
  });

  assert({
    given: 'the hosted URL',
    should: 'name the open session and where it returns',
    actual: context.world.openCheckout(url),
    expected: {
      sessionId,
      amount: 1000,
      quantity: 1,
      successUrl: parameters.success_url,
      cancelUrl: parameters.cancel_url,
    },
  });

  const events = await context.world.pay(sessionId);
  assert({
    given: 'the member pays',
    should: 'deliver what Stripe sends, in order',
    actual: types(events),
    expected: [
      'checkout.session.completed',
      'customer.subscription.created',
      'invoice.paid',
    ],
  });

  const completed = normalizeCheckoutSession(
    purchase,
    await port.retrieve(sessionId),
    'current',
  );
  const customerId =
    completed.kind === 'observed' && completed.session.kind === 'complete'
      ? completed.session.customerId
      : null;
  assert({
    given: 'the paid session read back',
    should: 'pass Daisy as complete with its customer and subscription',
    actual: completed,
    expected: {
      kind: 'observed',
      session: {
        kind: 'complete',
        id: sessionId,
        customerId: customerId!,
        subscriptionId: context.world.subscriptionOf(customerId!)!,
      },
      url: null,
    },
  });

  assert({
    given: 'a purchase whose create reply was lost',
    should: 'find the paid session through Checkout discovery',
    actual: (await discoverCheckout({ port, mode: 'test' }, purchase)).kind,
    expected: 'observed',
  });

  assert({
    given: 'the hosted URL after payment',
    should: 'no longer name an open Checkout',
    actual: context.world.openCheckout(url),
    expected: null,
  });

  assert({
    given: 'the requests Daisy made',
    should: 'be recorded without their queries',
    actual: context.world.calls().slice(0, 3),
    expected: [
      'POST /v1/checkout/sessions',
      'POST /v1/checkout/sessions',
      'GET /v1/checkout/sessions/cs_test_w1',
    ],
  });
});

test('Expiring an open Checkout', async () => {
  const context = setup();
  const { port, sessionId } = await checkout(context);
  assert({
    given: 'Daisy expires an open session',
    should: 'pass Daisy as expired without a URL',
    actual: normalizeCheckoutSession(
      purchase,
      await port.expire(sessionId),
      'subscribed',
    ),
    expected: {
      kind: 'observed',
      session: { kind: 'expired', id: sessionId, customerId: null },
      url: null,
    },
  });
});

test('The billing portal through the real SDK', async () => {
  const context = setup();
  const { customerId } = await subscribed(context);
  const open = createPortalSession({
    mode: 'test',
    configurationId: stripeWorldConfig.portalConfigurationId,
    returnOrigin: 'https://daisy.example',
    customer: async () => ({ id: customerId, mode: 'test' }),
    create: stripePortalPort(context.sdk),
  });
  const result = await open({
    userId: 'u'.repeat(24),
    actorId: 'u'.repeat(24),
  });
  const url = result.kind === 'redirect' ? result.url : '';

  assert({
    given: 'a member opening the portal',
    should: 'redirect to a hosted portal session Daisy accepts',
    actual: [
      result.kind,
      url.startsWith('https://billing.stripe.com/p/session/'),
    ],
    expected: ['redirect', true],
  });
  assert({
    given: 'the hosted portal URL',
    should: 'name the member and where it returns',
    actual: context.world.portalCustomer(url),
    expected: {
      customerId,
      returnUrl: 'https://daisy.example/settings/billing',
    },
  });
});

test('A Club plan through the real SDK (ADR 0148)', async () => {
  const context = setup();
  const port = stripeCheckoutPort(context.sdk);
  const parameters = checkoutParameters(clubPurchase);
  const created = await port.create(
    parameters,
    purchaseIdempotencyKey(clubPurchase),
  );
  const sessionId = (created as { id: string }).id;
  const url = `https://checkout.stripe.com/c/pay/${sessionId}`;

  assert({
    given: 'a Checkout Session the world created for three Club seats',
    should: 'pass Daisy as the open Club offer, with its hosted URL',
    actual: normalizeCheckoutSession(clubPurchase, created, 'current'),
    expected: {
      kind: 'observed',
      session: { kind: 'open', id: sessionId, customerId: null },
      url,
    },
  });
  assert({
    given: 'the hosted URL',
    should:
      "charge the seat price times the seats and return to the club's billing",
    actual: context.world.openCheckout(url),
    expected: {
      sessionId,
      amount: 3000,
      quantity: 3,
      successUrl: parameters.success_url,
      cancelUrl: parameters.cancel_url,
    },
  });

  await context.world.pay(sessionId);
  const session = await context.sdk.checkout.sessions.retrieve(sessionId);
  const customerId = session.customer as string;
  const vendorSubscriptionId = context.world.subscriptionOf(customerId)!;
  const identity = {
    subscriptionId: 'a'.repeat(24),
    vendorSubscriptionId,
    customerId,
    priceId: stripeWorldConfig.clubSeatPriceId,
    mode: 'test' as const,
  };
  const read = stripeSubscriptionReadPort(context.sdk);
  const observe = async (): Promise<unknown> => {
    const observed = await readClubSubscriptionObservation(read, identity);
    if (observed.kind !== 'observed') return observed;
    const { lifecycle, settlement } = observed.evidence;
    return {
      lifecycle,
      settlement: settlement.kind,
      endsAt: 'period' in settlement ? settlement.period.endsAt : null,
      seatCount: observed.seatCount,
      amountMinor: observed.amountMinor,
    };
  };
  const paidThrough = (periods: number) => ({
    lifecycle: 'active',
    settlement: 'paid',
    endsAt: iso(startMs + periods * periodMs),
    seatCount: 3,
    amountMinor: 1000,
  });

  assert({
    given: 'the paid Club Checkout',
    should: 'settle its first period through the Club normaliser, three seats',
    actual: await observe(),
    expected: paidThrough(1),
  });

  context.advance(periodMs);
  await context.world.renew(customerId);
  assert({
    given: 'a Club renewal',
    should: 'settle the next period as one line of the seat price × seats',
    actual: await observe(),
    expected: paidThrough(2),
  });

  const invoices = (await stripeClubPlanPort(context.sdk).invoices(
    customerId,
    vendorSubscriptionId,
  )) as { data: { total: number; billing_reason: string }[] };
  assert({
    given: "the club's invoice list",
    should: 'show the renewal and the first invoice at $30, newest first',
    actual: invoices.data.map((row) => [row.total, row.billing_reason]),
    expected: [
      [3000, 'subscription_cycle'],
      [3000, 'subscription_create'],
    ],
  });

  const portal = (configurationId: string) =>
    createPortalSession({
      mode: 'test',
      configurationId,
      returnOrigin: 'https://daisy.example',
      returnPath: `/clubs/${'o'.repeat(24)}/billing`,
      customer: async () => ({ id: customerId, mode: 'test' }),
      create: stripePortalPort(context.sdk),
    })({ userId: 'u'.repeat(24), actorId: 'u'.repeat(24) });
  assert({
    given:
      "a club's portal opened with the Club and then Premium configuration",
    should: "open only the Club plan's own configuration",
    actual: [
      (await portal(stripeWorldConfig.clubPortalConfigurationId)).kind,
      (await portal(stripeWorldConfig.portalConfigurationId)).kind,
    ],
    expected: ['redirect', 'unavailable'],
  });
});

test('Checkout quantities each plan sells', async () => {
  const context = setup();
  const create = async (price: string, quantity: string) => {
    const response = await context.world.fetch(
      'https://api.stripe.com/v1/checkout/sessions',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${stripeWorldConfig.secretKey}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          mode: 'subscription',
          'line_items[0][price]': price,
          'line_items[0][quantity]': quantity,
          success_url: 'https://daisy.example/done',
          cancel_url: 'https://daisy.example/back',
        }).toString(),
      },
    );
    return response.status;
  };
  const { premiumPriceId, clubSeatPriceId } = stripeWorldConfig;

  assert({
    given:
      'Premium at 1 and 2 seats, then a Club at 0, 1, 200, 201 and 1.5 seats',
    should: 'sell Premium only alone and a Club only 1 to 200 whole seats',
    actual: [
      await create(premiumPriceId, '1'),
      await create(premiumPriceId, '2'),
      await create(clubSeatPriceId, '0'),
      await create(clubSeatPriceId, '1'),
      await create(clubSeatPriceId, '200'),
      await create(clubSeatPriceId, '201'),
      await create(clubSeatPriceId, '1.5'),
    ],
    expected: [200, 400, 400, 200, 200, 400, 400],
  });
});

test('A subscription through renewal, failure, recovery and cancellation', async () => {
  const context = setup();
  const { customerId, identity } = await subscribed(context);
  const port = stripeSubscriptionReadPort(context.sdk);
  const observe = async (): Promise<unknown> => {
    const observed = await readSubscriptionObservation(port, identity);
    if (observed.kind !== 'observed') return observed;
    const { lifecycle, settlement } = observed.evidence;
    const range = (period: { startsAt: string; endsAt: string }) => [
      period.startsAt,
      period.endsAt,
    ];
    return {
      lifecycle,
      settlement: settlement.kind,
      period: 'period' in settlement ? range(settlement.period) : null,
      previous:
        'previous' in settlement ? range(settlement.previous.period) : null,
      cancelAtPeriodEnd: observed.cancelAtPeriodEnd,
      cancelAt: observed.cancelAt,
    };
  };
  const period = (index: number) => [
    iso(startMs + index * periodMs),
    iso(startMs + (index + 1) * periodMs),
  ];
  const state = (overrides: object) => ({
    lifecycle: 'active',
    settlement: 'paid',
    period: period(0),
    previous: null,
    cancelAtPeriodEnd: false,
    cancelAt: null,
    ...overrides,
  });

  assert({
    given: 'a paid Checkout',
    should: 'evidence the first paid period',
    actual: await observe(),
    expected: state({}),
  });

  let early = '';
  await context.world.renew(customerId).catch((error: Error) => {
    early = error.message;
  });
  assert({
    given: 'a renewal before the period ends',
    should: 'refuse to move the world',
    actual: early.includes('period ends'),
    expected: true,
  });

  context.advance(periodMs);
  assert({
    given: 'the period ends and Stripe holds the renewal as a draft',
    should: 'deliver only the subscription update',
    actual: types(await context.world.beginRenewal(customerId)),
    expected: ['customer.subscription.updated'],
  });
  assert({
    given: 'a renewal held as a draft',
    should: 'evidence renewal_due with the previous paid period',
    actual: await observe(),
    expected: state({
      settlement: 'renewal_due',
      period: period(1),
      previous: period(0),
    }),
  });
  assert({
    given: 'the held renewal is collected',
    should: 'deliver the paid invoice, then the subscription update',
    actual: types(await context.world.renew(customerId)),
    expected: ['invoice.paid', 'customer.subscription.updated'],
  });
  assert({
    given: 'a paid renewal',
    should: 'evidence the next paid period',
    actual: await observe(),
    expected: state({ period: period(1) }),
  });

  context.advance(periodMs);
  assert({
    given: 'the next renewal fails',
    should: 'deliver the failed payment, then the subscription update',
    actual: types(await context.world.failRenewal(customerId)),
    expected: ['invoice.payment_failed', 'customer.subscription.updated'],
  });
  assert({
    given: 'a failed renewal',
    should: 'evidence renewal_failed with the previous paid period',
    actual: await observe(),
    expected: state({
      lifecycle: 'past_due',
      settlement: 'renewal_failed',
      period: period(2),
      previous: period(1),
    }),
  });

  context.advance(5_000);
  await context.world.recover(customerId);
  assert({
    given: 'the member updates the card and the open renewal is paid',
    should: 'evidence the renewal period paid again',
    actual: await observe(),
    expected: state({ period: period(2) }),
  });

  await context.world.cancelAtPeriodEnd(customerId);
  assert({
    given: 'the member cancels in the portal',
    should: 'evidence the subscription ending at its period end',
    actual: await observe(),
    expected: state({
      period: period(2),
      cancelAtPeriodEnd: true,
      cancelAt: period(2)[1],
    }),
  });

  await context.world.keep(customerId);
  assert({
    given: 'the member renews in the portal',
    should: 'evidence the subscription renewing again',
    actual: await observe(),
    expected: state({ period: period(2) }),
  });

  await context.world.cancelAtPeriodEnd(customerId);
  context.advance(periodMs);
  assert({
    given: 'the cancelled period ends',
    should: 'deliver the subscription deletion',
    actual: types(await context.world.endPeriod(customerId)),
    expected: ['customer.subscription.deleted'],
  });
  assert({
    given: 'an ended subscription',
    should: 'evidence lifecycle canceled with its last paid period',
    actual: await observe(),
    expected: state({
      lifecycle: 'canceled',
      period: period(2),
      cancelAtPeriodEnd: true,
      cancelAt: period(2)[1],
    }),
  });

  const verified = await Promise.all(
    context.deliveries.map((delivery) =>
      verifyBillingWebhook({
        ...delivery,
        secret: stripeWorldConfig.webhookSecret,
        mode: 'test',
      }),
    ),
  );
  assert({
    given: 'every event the world delivered on the way',
    should: "verify through Daisy's own verifier and name the member",
    actual: verified.map((result) =>
      result.kind === 'accepted' && 'customerId' in result.hint
        ? result.hint.customerId
        : result.kind,
    ),
    expected: context.deliveries.map(() => customerId),
  });
});

test('Closure: a renewal collected after closure is a refund', async () => {
  const context = setup();
  const { customerId, identity } = await subscribed(context);
  const cleanup = stripeCleanupPort(context.sdk);
  const owner = {
    customerId,
    vendorSubscriptionId: identity.vendorSubscriptionId,
    priceId: identity.priceId,
    mode: 'test' as const,
  };
  context.advance(periodMs);
  await context.world.failRenewal(customerId);

  const canceled = (await cleanup.cancelSubscription(
    identity.vendorSubscriptionId,
  )) as { status: string };
  assert({
    given: 'closure cancels the subscription now',
    should: 'answer canceled and then deliver the deletion',
    actual: [canceled.status, types(await context.world.settled())],
    expected: ['canceled', ['customer.subscription.deleted']],
  });

  const closedAt = iso(context.at());
  context.advance(2_000);
  await context.world.collectOpenInvoice(customerId);

  const invoices = (await cleanup.invoices({
    customer: customerId,
    afterId: null,
  })) as {
    data: unknown[];
  };
  const reads = invoices.data.map((row) =>
    readCleanupInvoiceIdentity({ mode: 'test', customerId }, row),
  );
  assert({
    given: "closure's invoice scan",
    should: 'read both invoices as owned, newest first',
    actual: reads.map((read) => read?.source.priceId),
    expected: [owner.priceId, owner.priceId],
  });

  const reader = createClosurePaymentReader({
    port: stripeClosurePaymentReadPort(context.sdk),
    clock: context.clock,
    mode: 'test',
  });
  const passPort = stripeInvoicePassReadPort(context.sdk);
  const dispositions = await Promise.all(
    reads.map(async (read) => {
      const page = (await passPort.payments({
        invoice: read!.invoiceId,
        limit: 20,
      })) as { data: { id: string }[] };
      return reader({ owner, paymentId: page.data[0]!.id, closedAt });
    }),
  );
  assert({
    given: 'the late renewal payment and the original payment',
    should: 'refund the late one and keep the one before closure',
    actual: dispositions.map((result) => result.kind),
    expected: ['refund', 'pre-closure'],
  });

  const late = dispositions[0]!;
  const chargeId = late.kind === 'refund' ? late.payment.chargeId : '';
  const refunds = stripeRefundPort(context.sdk);
  const parameters = {
    charge: chargeId,
    amount: 1000,
    metadata: { daisy_refund_action_id: 'r'.repeat(24) },
  };
  const first = (await refunds.create(parameters, 'refund-key')) as {
    id: string;
  };
  const again = (await refunds.create(parameters, 'refund-key')) as {
    id: string;
  };
  const listed = (await refunds.list({ charge: chargeId, limit: 100 })) as {
    data: { id: string }[];
  };
  const retrieved = (await refunds.retrieve(first.id)) as { status: string };
  assert({
    given: 'the refund created twice under one idempotency key',
    should: 'make one succeeded refund',
    actual: [again.id, listed.data.map((row) => row.id), retrieved.status],
    expected: [first.id, [first.id], 'succeeded'],
  });

  const deleted = await cleanup.deleteCustomer(customerId);
  const read = await cleanup.customer(customerId);
  assert({
    given: 'closure deletes the customer',
    should: 'answer, and later read, the deleted stub',
    actual: [deleted, read].map((value) => ({ ...(value as object) })),
    expected: [
      { id: customerId, object: 'customer', deleted: true },
      { id: customerId, object: 'customer', deleted: true },
    ],
  });

  assert({
    given: 'the events those calls caused',
    should: 'be delivered after each reply',
    actual: types(await context.world.settled()),
    expected: [
      'customer.subscription.deleted',
      'refund.created',
      'customer.deleted',
    ],
  });
  const lastTwo = context.deliveries.slice(-2);
  const hints = await Promise.all(
    lastTwo.map((delivery) =>
      verifyBillingWebhook({
        ...delivery,
        secret: stripeWorldConfig.webhookSecret,
        mode: 'test',
      }),
    ),
  );
  assert({
    given: 'the refund and customer deletion events',
    should: "verify through Daisy's verifier",
    actual: hints.map((hint) =>
      hint.kind === 'accepted'
        ? 'refund' in hint.hint
          ? hint.hint.refund.chargeId
          : 'customerId' in hint.hint
            ? hint.hint.customerId
            : null
        : hint.kind,
    ),
    expected: [chargeId, customerId],
  });
});

test('Refusals', async () => {
  const context = setup();
  const request = (path: string, key: string) =>
    context.world.fetch(`https://api.stripe.com${path}`, {
      headers: { authorization: `Bearer ${key}` },
    });
  const unknown = await request('/v1/coupons', stripeWorldConfig.secretKey);
  const unauthorized = await request(
    '/v1/customers/cus_w1',
    'sk_test_someone_else',
  );
  const missing = await request(
    '/v1/customers/cus_w1',
    stripeWorldConfig.secretKey,
  );
  let downstream = '';
  await context.world
    .fetch('https://example.invalid/')
    .catch((error: Error) => {
      downstream = error.message;
    });

  assert({
    given: 'an unknown Stripe route, a wrong key and an unknown customer',
    should: 'answer 404, 401 and 404 with Stripe error bodies',
    actual: [
      unknown.status,
      ((await unknown.json()) as { error: { type: string } }).error.type,
      unauthorized.status,
      missing.status,
      ((await missing.json()) as { error: { code: string } }).error.code,
    ],
    expected: [404, 'invalid_request_error', 401, 404, 'resource_missing'],
  });
  assert({
    given: 'a non-Stripe URL and no downstream',
    should: 'refuse it',
    actual: downstream.includes('no downstream'),
    expected: true,
  });
});

test('Idempotent refunds and request keys behave as Stripe does', async () => {
  const context = setup();
  const { customerId } = await subscribed(context);
  const listed = (await (
    await context.world.fetch(
      'https://api.stripe.com/v1/invoice_payments?expand[0]=data.payment.payment_intent.latest_charge',
      { headers: { authorization: `Bearer ${stripeWorldConfig.secretKey}` } },
    )
  ).json()) as {
    data: {
      payment: { payment_intent: { latest_charge: string | { id: string } } };
    }[];
  };
  const latest = listed.data[0]?.payment.payment_intent.latest_charge;
  const chargeId = typeof latest === 'string' ? latest : (latest?.id ?? '');
  const refund = (amount: string, key: string, extra = '') =>
    context.world.fetch('https://api.stripe.com/v1/refunds', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${stripeWorldConfig.secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
        'idempotency-key': key,
      },
      body: `charge=${chargeId}&amount=${amount}${extra}`,
    });
  const refused = await refund('0', 'key_a');
  const corrected = await refund('400', 'key_a');
  const replayed = await refund('400', 'key_a');
  const changed = await refund('500', 'key_a');
  const polluted = await refund('100', 'key_b', '&__proto__[polluted]=yes');
  assert({
    given:
      'a refused refund retried under its key, the same request again, a changed one under that key, and a prototype key in the body',
    should:
      'not save the refusal, replay the executed refund, refuse the changed reuse, and drop the prototype key',
    actual: [
      refused.status,
      corrected.status,
      (await replayed.json()).id === (await corrected.clone().json()).id,
      changed.status,
      polluted.status,
      ({} as Record<string, unknown>).polluted,
      context.world.refundsOf(customerId).map((row) => row.amount),
    ],
    expected: [400, 200, true, 400, 200, undefined, [400, 100]],
  });
});
