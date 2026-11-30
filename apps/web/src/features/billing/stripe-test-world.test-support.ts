import Stripe from 'stripe';
import { instantMs, type Clock } from '@daisy/clock';
import { clubSeatBounds } from '@daisy/protocol/club-seats';
import { premiumOffers } from './premium-price';
import { clubSeatOffer } from './club-price';

/**
 * A stateful stand-in for the Stripe API at Daisy's vendor `fetch` boundary.
 * The real SDK talks to it over real HTTP requests; it answers in Stripe's
 * wire format and delivers the signed events Stripe would send. It models two
 * plans, each with its own price, product and portal configuration:
 * individual Premium (exactly one seat at the launch price) and a Club plan
 * (ADR 0148: 1 to 200 seats at the Club seat price, the seat count carried as
 * the subscription item's quantity, and each creation or renewal invoice one
 * non-prorated line of the seat price times the seats). Seat changes on a
 * live Club subscription are not modelled and answer 404.
 */

/**
 * The fixture configuration the world accepts. Every value passes
 * packages/config's STRIPE_* validation, and none looks like a real Stripe
 * credential to secret scanning (ISSUE-300).
 */
export const stripeWorldConfig = {
  secretKey: 'sk_test_daisy_world_fixture',
  webhookSecret: 'whsec_daisy_world_fixture',
  premiumPriceId: 'price_daisyWorldLaunchUsd10',
  portalConfigurationId: 'bpc_daisyWorld',
  clubSeatPriceId: 'price_daisyWorldClubSeatUsd10',
  clubPortalConfigurationId: 'bpc_daisyWorldClub',
} as const;

type StripeWorldEvent = { readonly id: string; readonly type: string };
type Events = Promise<readonly StripeWorldEvent[]>;

export type StripeTestWorld = {
  /** The vendor transport: answers https://api.stripe.com/v1/*; any other URL goes to `downstream`. Unknown Stripe routes answer 404 with a Stripe error body, so a new vendor call cannot pass unnoticed. */
  readonly fetch: typeof fetch;
  /** Fixture configuration matching what the world accepts. */
  readonly config: typeof stripeWorldConfig;
  /** The Checkout Session a hosted Checkout URL names, while it is open; null otherwise. */
  readonly openCheckout: (url: string) => {
    readonly sessionId: string;
    /** What the hosted page charges: the price times its seats. */
    readonly amount: number;
    readonly quantity: number;
    readonly successUrl: string;
    readonly cancelUrl: string;
  } | null;
  /** The customer a hosted Portal URL names; null otherwise. */
  readonly portalCustomer: (url: string) => {
    readonly customerId: string;
    readonly returnUrl: string;
  } | null;
  /** The member's current subscription id (newest), or null. */
  readonly subscriptionOf: (customerId: string) => string | null;
  /** Every request Daisy made, in order, as "METHOD /v1/path" (no query). */
  readonly calls: () => readonly string[];
  /** Every refund the world holds, by customer and amount (each succeeded at once). */
  readonly refundsOf: (
    customerId: string,
  ) => readonly { readonly id: string; readonly amount: number }[];
  /** Whether the customer was deleted. */
  readonly customerDeleted: (customerId: string) => boolean;
  /** Every customer the world created, so a suite can clean up after an early failure. */
  readonly customerIds: () => readonly string[];
  /** Each signed delivery Daisy refused or that failed, as a message, in order. */
  readonly deliveryFailures: () => readonly string[];
  /**
   * Events an API call caused (a cancel, a customer deletion, a refund) are
   * delivered after its reply, as Stripe sends them. This resolves with every
   * such event once each delivery answered, and rejects if one was refused.
   */
  readonly settled: () => Events;
  readonly pay: (sessionId: string) => Events;
  /** The period ends and Stripe issues the renewal as a draft, held about an hour before collection. Event: customer.subscription.updated. */
  readonly beginRenewal: (customerId: string) => Events;
  /** Collects the renewal: the held draft when one was begun, otherwise a new renewal at the period end. */
  readonly renew: (customerId: string) => Events;
  readonly failRenewal: (customerId: string) => Events;
  readonly recover: (customerId: string) => Events;
  readonly cancelAtPeriodEnd: (customerId: string) => Events;
  readonly keep: (customerId: string) => Events;
  readonly endPeriod: (customerId: string) => Events;
  readonly collectOpenInvoice: (customerId: string) => Events;
  /** A retry of the open renewal goes in flight: until it lands, the invoice cannot be voided. */
  readonly beginCollection: (customerId: string) => void;
  /** Whether the invoice was voided. */
  readonly invoiceVoided: (invoiceId: string) => boolean;
  /** The customer's invoices, newest first, with their status. */
  readonly invoicesOf: (
    customerId: string,
  ) => readonly { readonly id: string; readonly status: string }[];
};

type WorldInput = {
  readonly clock: Clock;
  readonly ids: () => string;
  readonly periodMs?: number;
  readonly deliver: (request: Request) => Promise<Response>;
  readonly downstream?: typeof fetch;
};

type Params = { [key: string]: string | Params };
type Call = {
  readonly method: string;
  readonly path: string;
  readonly params: Params;
};
type Reply = { readonly status: number; readonly body: unknown };
type Json = Record<string, unknown>;

/** A price the world sells, with its product and the portal configuration its customers open. */
type Plan = {
  readonly priceId: string;
  readonly productId: string;
  readonly name: string;
  readonly unitAmount: number;
  readonly lookupKey: string;
  readonly portalConfigurationId: string;
  readonly maxQuantity: number;
  /** Stripe's refusal of a quantity outside 1..maxQuantity. */
  readonly quantityRule: string;
};
/** What a session sells and a subscription or invoice bills: a plan and its seats. */
type Line = { readonly plan: Plan; readonly quantity: number };
const lineAmount = (line: Line) => line.plan.unitAmount * line.quantity;

type Customer = { readonly id: string; created: number; deleted: boolean };
type Session = {
  readonly id: string;
  readonly seq: number;
  readonly created: number;
  readonly expiresAt: number;
  readonly clientReferenceId: string | null;
  readonly metadata: Params;
  readonly subscriptionMetadata: Params;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly uiMode: string;
  readonly line: Line;
  status: 'open' | 'complete' | 'expired';
  customer: string | null;
  subscription: string | null;
};
type Subscription = {
  readonly id: string;
  readonly seq: number;
  readonly customer: string;
  readonly created: number;
  readonly itemId: string;
  readonly line: Line;
  readonly metadata: Params;
  status: 'active' | 'past_due' | 'canceled';
  periodStart: number;
  periodEnd: number;
  latestInvoice: string | null;
  cancelAtPeriodEnd: boolean;
  cancelAt: number | null;
  canceledAt: number | null;
  endedAt: number | null;
};
type Invoice = {
  readonly id: string;
  readonly seq: number;
  readonly customer: string;
  readonly subscription: string;
  readonly itemId: string;
  readonly lineId: string;
  readonly line: Line;
  readonly created: number;
  readonly billingReason: 'subscription_create' | 'subscription_cycle';
  readonly periodStart: number;
  readonly periodEnd: number;
  readonly amount: number;
  status: 'draft' | 'open' | 'paid' | 'uncollectible' | 'void';
  paidAt: number | null;
  attemptCount: number;
  /** Stripe's automatic collection; cancelling the subscription turns it off. */
  autoAdvance: boolean;
  voidedAt: number | null;
};
/**
 * An InvoicePayment. Finalizing an invoice creates its default payment,
 * `open` until paid; voiding the invoice cancels it (ISSUE-1588).
 */
type Payment = {
  readonly id: string;
  readonly seq: number;
  readonly invoice: Invoice;
  readonly intent: string;
  readonly customer: string;
  readonly amount: number;
  readonly created: number;
  status: 'open' | 'paid' | 'canceled';
  charge: string | null;
  paidAt: number | null;
  canceledAt: number | null;
  /** A charge in flight (a retry processing): Stripe will not void its invoice. */
  processing: boolean;
};
type Refund = {
  readonly id: string;
  readonly seq: number;
  readonly charge: string;
  readonly intent: string;
  readonly customer: string;
  readonly amount: number;
  readonly created: number;
  readonly metadata: Params;
};
type Portal = {
  readonly id: string;
  readonly customer: string;
  readonly returnUrl: string;
  readonly url: string;
  readonly created: number;
};

const defaultPeriodMs = 30 * 24 * 60 * 60 * 1000;
const stripeHost = 'api.stripe.com';
const webhookUrl = 'https://daisy.invalid/api/webhooks/stripe';
const premiumOffer = premiumOffers.launch;

const stripeError = (
  status: number,
  message: string,
  extra: Json = {},
): Reply => ({
  status,
  body: { error: { type: 'invalid_request_error', message, ...extra } },
});
const missing = (kind: string, id: string) =>
  stripeError(404, `No such ${kind}: '${id}'`, {
    code: 'resource_missing',
    param: 'id',
  });
const invalid = (param: string, message: string) =>
  stripeError(400, message, { code: 'parameter_invalid', param });
const ok = (body: unknown): Reply => ({ status: 200, body });

/** Keys a request may not write through: each would reach an object's prototype. */
const unsafeKeys = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * `line_items[0][price]=x` becomes `{ line_items: { 0: { price: 'x' } } }`,
 * built only from the request's own keys: a key that would write through to a
 * prototype is dropped.
 */
function parseParams(search: URLSearchParams, into: Params = {}): Params {
  for (const [key, value] of search) {
    const path = key.replaceAll(']', '').split('[');
    if (path.some((part) => unsafeKeys.has(part))) continue;
    const leaf = path.pop() ?? key;
    let node = into;
    path.forEach((part) => {
      const next = Object.hasOwn(node, part) ? node[part] : undefined;
      node = typeof next === 'object' ? next : (node[part] = {});
    });
    node[leaf] = value;
  }
  return into;
}
const text = (params: Params | undefined, key: string) => {
  const value = params?.[key];
  return typeof value === 'string' ? value : undefined;
};
const child = (params: Params | undefined, key: string) => {
  const value = params?.[key];
  return typeof value === 'object' ? value : undefined;
};
const entries = (params: Params | undefined) =>
  Object.entries(params ?? {})
    .filter(([key]) => /^[0-9]+$/.test(key))
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, value]) => value);
const expansions = (params: Params, prefix = '') =>
  new Set(
    entries(child(params, 'expand'))
      .filter((value): value is string => typeof value === 'string')
      .filter((value) => value.startsWith(prefix))
      .map((value) => value.slice(prefix.length)),
  );
const flat = (params: Params): Json =>
  Object.fromEntries(
    Object.entries(params).map(([key, value]) => [
      key,
      typeof value === 'string' ? value : flat(value),
    ]),
  );
const newestFirst = <Row extends { readonly seq: number }>(
  rows: Iterable<Row>,
) => [...rows].sort((a, b) => b.seq - a.seq);

/** One Stripe list page, newest first, honouring `limit` and `starting_after`. */
function page<Row extends { readonly id: string }>(
  rows: readonly Row[],
  params: Params,
  url: string,
  render: (row: Row) => unknown,
): Reply {
  const limit = Number(text(params, 'limit') ?? '10');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    return invalid('limit', 'Invalid limit: must be between 1 and 100');
  const after = text(params, 'starting_after');
  const start =
    after === undefined ? 0 : rows.findIndex((row) => row.id === after) + 1;
  if (after !== undefined && start === 0) return missing('object', after);
  const data = rows.slice(start, start + limit);
  return ok({
    object: 'list',
    data: data.map(render),
    has_more: start + limit < rows.length,
    url,
  });
}

function createdFilter(params: Params) {
  const range = child(params, 'created');
  const bound = (key: string) => {
    const value = text(range, key);
    return value === undefined ? undefined : Number(value);
  };
  const [gte, gt, lte, lt] = ['gte', 'gt', 'lte', 'lt'].map(bound);
  const exact = text(params, 'created');
  return (created: number) =>
    (exact === undefined || created === Number(exact)) &&
    (gte === undefined || created >= gte) &&
    (gt === undefined || created > gt) &&
    (lte === undefined || created <= lte) &&
    (lt === undefined || created < lt);
}

function priceObject(plan: Plan, created: number) {
  return {
    id: plan.priceId,
    object: 'price',
    active: true,
    billing_scheme: 'per_unit',
    created,
    currency: 'usd',
    livemode: false,
    lookup_key: plan.lookupKey,
    metadata: {},
    nickname: null,
    product: plan.productId,
    recurring: {
      interval: 'month',
      interval_count: 1,
      meter: null,
      usage_type: 'licensed',
    },
    tax_behavior: 'exclusive',
    type: 'recurring',
    unit_amount: plan.unitAmount,
    unit_amount_decimal: String(plan.unitAmount),
  };
}

function idSource(ids: () => string) {
  return (prefix: string) => {
    const suffix = ids();
    // Daisy's event and customer patterns refuse underscores after the prefix.
    if (!/^[A-Za-z0-9]+$/.test(suffix))
      throw new RangeError('Stripe world ids must be alphanumeric');
    return `${prefix}_${suffix}`;
  };
}

function periodSeconds(periodMs: number) {
  if (!Number.isSafeInteger(periodMs) || periodMs < 1000 || periodMs % 1000)
    throw new RangeError('periodMs must be a positive whole number of seconds');
  return periodMs / 1000;
}

/** Top-level fields that changed, as Stripe's `previous_attributes` shows them. */
function previousAttributes(before: Json, after: Json) {
  return Object.fromEntries(
    Object.entries(before).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(after[key]),
    ),
  );
}

export function createStripeTestWorld(input: WorldInput): StripeTestWorld {
  const config = stripeWorldConfig;
  const premium: Plan = {
    priceId: config.premiumPriceId,
    productId: 'prod_daisyWorldPremium',
    name: 'Daisy Premium',
    unitAmount: premiumOffer.unitAmount,
    lookupKey: premiumOffer.lookupKey,
    portalConfigurationId: config.portalConfigurationId,
    maxQuantity: 1,
    quantityRule: 'Premium sells one seat',
  };
  const club: Plan = {
    priceId: config.clubSeatPriceId,
    productId: 'prod_daisyWorldClubSeat',
    name: 'Daisy Club seat',
    unitAmount: clubSeatOffer.unitAmount,
    lookupKey: clubSeatOffer.lookupKey,
    portalConfigurationId: config.clubPortalConfigurationId,
    maxQuantity: clubSeatBounds.maxSeats,
    quantityRule: `A Club sells 1 to ${clubSeatBounds.maxSeats} seats`,
  };
  const plans = [premium, club];
  const period = periodSeconds(input.periodMs ?? defaultPeriodMs);
  const id = idSource(input.ids);
  const now = () => Math.floor(instantMs(input.clock.now()) / 1000);
  const bornAt = now();
  let sequence = 0;
  const seq = () => ++sequence;

  const customers = new Map<string, Customer>();
  const sessions = new Map<string, Session>();
  const subscriptions = new Map<string, Subscription>();
  const invoices = new Map<string, Invoice>();
  const payments = new Map<string, Payment>();
  const refunds = new Map<string, Refund>();
  const portals = new Map<string, Portal>();
  const replays = new Map<
    string,
    { readonly sent: string; readonly reply: Reply }
  >();
  const requests: string[] = [];
  const background: StripeWorldEvent[] = [];
  let backgroundWork: Promise<void> = Promise.resolve();
  let backgroundFailure: Error | null = null;

  // --- Wire rendering --------------------------------------------------------

  /** Stripe expires an open session at its `expires_at`; reads see it lazily. */
  const current = (session: Session) => {
    if (session.status === 'open' && now() >= session.expiresAt)
      session.status = 'expired';
    return session;
  };
  const renderSession = (session: Session, lineItems: boolean) => ({
    id: session.id,
    object: 'checkout.session',
    after_expiration: null,
    allow_promotion_codes: null,
    amount_subtotal: lineAmount(session.line),
    amount_total: lineAmount(session.line),
    automatic_tax: { enabled: true, liability: null, status: 'complete' },
    cancel_url: session.cancelUrl,
    client_reference_id: session.clientReferenceId,
    created: session.created,
    currency: 'usd',
    customer: session.customer,
    expires_at: session.expiresAt,
    livemode: false,
    metadata: flat(session.metadata),
    mode: 'subscription',
    payment_status: session.status === 'complete' ? 'paid' : 'unpaid',
    recovered_from: null,
    status: session.status,
    subscription: session.subscription,
    success_url: session.successUrl,
    total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 },
    ui_mode: session.uiMode,
    url: session.status === 'open' ? hostedCheckoutUrl(session.id) : null,
    ...(lineItems
      ? {
          line_items: {
            object: 'list',
            data: [
              {
                id: `li_${session.id.slice('cs_test_'.length)}`,
                object: 'item',
                amount_discount: 0,
                amount_subtotal: lineAmount(session.line),
                amount_tax: 0,
                amount_total: lineAmount(session.line),
                currency: 'usd',
                description: session.line.plan.name,
                price: priceObject(session.line.plan, bornAt),
                quantity: session.line.quantity,
              },
            ],
            has_more: false,
            url: `/v1/checkout/sessions/${session.id}/line_items`,
          },
        }
      : {}),
  });
  const renderSubscription = (sub: Subscription): Json => ({
    id: sub.id,
    object: 'subscription',
    billing_cycle_anchor: sub.created,
    cancel_at: sub.cancelAt,
    cancel_at_period_end: sub.cancelAtPeriodEnd,
    canceled_at: sub.canceledAt,
    cancellation_details: {
      comment: null,
      feedback: null,
      reason: sub.canceledAt === null ? null : 'cancellation_requested',
    },
    collection_method: 'charge_automatically',
    created: sub.created,
    currency: 'usd',
    customer: sub.customer,
    ended_at: sub.endedAt,
    items: {
      object: 'list',
      data: [
        {
          id: sub.itemId,
          object: 'subscription_item',
          created: sub.created,
          current_period_end: sub.periodEnd,
          current_period_start: sub.periodStart,
          metadata: {},
          price: priceObject(sub.line.plan, bornAt),
          quantity: sub.line.quantity,
          subscription: sub.id,
        },
      ],
      has_more: false,
      total_count: 1,
      url: `/v1/subscription_items?subscription=${sub.id}`,
    },
    latest_invoice: sub.latestInvoice,
    livemode: false,
    metadata: flat(sub.metadata),
    start_date: sub.created,
    status: sub.status,
  });
  const renderInvoice = (invoice: Invoice): Json => {
    const paid = invoice.status === 'paid' ? invoice.amount : 0;
    return {
      id: invoice.id,
      object: 'invoice',
      account_country: 'US',
      amount_due: invoice.amount,
      amount_overpaid: 0,
      amount_paid: paid,
      amount_remaining: invoice.amount - paid,
      starting_balance: 0,
      attempt_count: invoice.attemptCount,
      attempted: invoice.attemptCount > 0,
      auto_advance:
        invoice.status === 'draft' || invoice.status === 'open'
          ? invoice.autoAdvance
          : false,
      billing_reason: invoice.billingReason,
      collection_method: 'charge_automatically',
      created: invoice.created,
      currency: 'usd',
      customer: invoice.customer,
      livemode: false,
      metadata: {},
      parent: {
        type: 'subscription_details',
        quote_details: null,
        subscription_details: {
          metadata: {},
          subscription: invoice.subscription,
        },
      },
      status: invoice.status,
      status_transitions: {
        finalized_at: invoice.status === 'draft' ? null : invoice.created,
        marked_uncollectible_at: null,
        paid_at: invoice.paidAt,
        voided_at: invoice.voidedAt,
      },
      subtotal: invoice.amount,
      total: invoice.amount,
      lines: {
        object: 'list',
        data: [
          {
            id: invoice.lineId,
            object: 'line_item',
            amount: invoice.amount,
            currency: 'usd',
            description: `${invoice.line.quantity} × ${invoice.line.plan.name}`,
            invoice: invoice.id,
            livemode: false,
            metadata: {},
            parent: {
              type: 'subscription_item_details',
              invoice_item_details: null,
              subscription_item_details: {
                invoice_item: null,
                proration: false,
                proration_details: { credited_items: null },
                subscription: invoice.subscription,
                subscription_item: invoice.itemId,
              },
            },
            period: { start: invoice.periodStart, end: invoice.periodEnd },
            pricing: {
              type: 'price_details',
              price_details: {
                price: invoice.line.plan.priceId,
                product: invoice.line.plan.productId,
              },
              unit_amount_decimal: String(invoice.line.plan.unitAmount),
            },
            quantity: invoice.line.quantity,
          },
        ],
        has_more: false,
        total_count: 1,
        url: `/v1/invoices/${invoice.id}/lines`,
      },
    };
  };
  const chargeRefunded = (charge: string) =>
    [...refunds.values()]
      .filter((refund) => refund.charge === charge)
      .reduce((sum, refund) => sum + refund.amount, 0);
  const renderCharge = (payment: Payment) => {
    const charge = payment.charge ?? '';
    const refunded = chargeRefunded(charge);
    return {
      id: charge,
      object: 'charge',
      amount: payment.amount,
      amount_captured: payment.amount,
      amount_refunded: refunded,
      captured: true,
      created: payment.paidAt,
      currency: 'usd',
      customer: payment.customer,
      livemode: false,
      paid: true,
      payment_intent: payment.intent,
      refunded: refunded === payment.amount,
      status: 'succeeded',
    };
  };
  const intentStatus = (payment: Payment) =>
    payment.status === 'paid'
      ? 'succeeded'
      : payment.status === 'canceled'
        ? 'canceled'
        : payment.processing
          ? 'processing'
          : 'requires_payment_method';
  const renderIntent = (payment: Payment, latestCharge: boolean) => ({
    id: payment.intent,
    object: 'payment_intent',
    amount: payment.amount,
    amount_received: payment.status === 'paid' ? payment.amount : 0,
    created: payment.created,
    currency: 'usd',
    customer: payment.customer,
    latest_charge:
      payment.charge === null
        ? null
        : latestCharge
          ? renderCharge(payment)
          : payment.charge,
    livemode: false,
    status: intentStatus(payment),
  });
  const renderPayment = (payment: Payment, expand: ReadonlySet<string>) => {
    const { invoice } = payment;
    const intent = [...expand].some((path) =>
      path.startsWith('payment.payment_intent'),
    );
    return {
      id: payment.id,
      object: 'invoice_payment',
      amount_paid: payment.status === 'paid' ? payment.amount : null,
      amount_requested: payment.amount,
      created: payment.created,
      currency: 'usd',
      invoice: expand.has('invoice') ? renderInvoice(invoice) : invoice.id,
      is_default: true,
      livemode: false,
      payment: {
        type: 'payment_intent',
        payment_intent: intent
          ? renderIntent(
              payment,
              expand.has('payment.payment_intent.latest_charge'),
            )
          : payment.intent,
      },
      status: payment.status,
      status_transitions: {
        canceled_at: payment.canceledAt,
        paid_at: payment.paidAt,
      },
    };
  };
  const renderRefund = (refund: Refund) => ({
    id: refund.id,
    object: 'refund',
    amount: refund.amount,
    charge: refund.charge,
    created: refund.created,
    currency: 'usd',
    customer: refund.customer,
    metadata: flat(refund.metadata),
    payment_intent: refund.intent,
    reason: null,
    status: 'succeeded',
  });
  const renderCustomer = (customer: Customer) =>
    customer.deleted
      ? { id: customer.id, object: 'customer', deleted: true }
      : {
          id: customer.id,
          object: 'customer',
          created: customer.created,
          email: null,
          livemode: false,
          metadata: {},
          name: null,
        };

  // --- Events --------------------------------------------------------------

  const event = (
    type: string,
    object: unknown,
    previous?: Json,
  ): Json & StripeWorldEvent => ({
    id: id('evt'),
    object: 'event',
    api_version: '2026-10-28.endive',
    created: now(),
    data: {
      object,
      ...(previous === undefined ? {} : { previous_attributes: previous }),
    },
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
  });
  const failures: string[] = [];
  async function deliverOne(value: Json & StripeWorldEvent) {
    const payload = JSON.stringify(value);
    const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
      payload,
      secret: config.webhookSecret,
      timestamp: now(),
    });
    const response = await input.deliver(
      new Request(webhookUrl, {
        method: 'POST',
        body: payload,
        headers: {
          'content-type': 'application/json',
          'stripe-signature': signature,
        },
      }),
    );
    if (!response.ok) {
      const failure = `Daisy answered ${value.type} (${value.id}) with ${response.status}`;
      failures.push(failure);
      throw new Error(failure);
    }
  }
  async function deliverAll(
    events: readonly (Json & StripeWorldEvent)[],
  ): Events {
    for (const value of events) await deliverOne(value);
    return events.map(({ id: eventId, type }) => ({ id: eventId, type }));
  }
  /** Stripe sends an API call's events after the reply; `settled` awaits them. */
  const deliverLater = (events: readonly (Json & StripeWorldEvent)[]) => {
    backgroundWork = backgroundWork.then(async () => {
      try {
        background.push(...(await deliverAll(events)));
      } catch (error) {
        backgroundFailure ??=
          error instanceof Error ? error : new Error(String(error));
      }
    });
  };

  // --- State helpers --------------------------------------------------------

  const newestSubscription = (customerId: string) =>
    newestFirst(subscriptions.values()).find(
      (sub) => sub.customer === customerId,
    );
  const requireSubscription = (customerId: string) => {
    const sub = newestSubscription(customerId);
    if (!sub)
      throw new Error(`Stripe world: ${customerId} has no subscription`);
    return sub;
  };
  const requirePeriodOver = (sub: Subscription, verb: string) => {
    if (now() < sub.periodEnd)
      throw new Error(`Stripe world: ${verb} before ${sub.id}'s period ends`);
  };
  /** The invoice's default payment, which finalizing it creates. */
  const defaultPayment = (invoice: Invoice) =>
    [...payments.values()].find((payment) => payment.invoice === invoice);
  /** Finalizes: the invoice opens with its default payment, open until paid. */
  const finalize = (invoice: Invoice) => {
    invoice.status = 'open';
    const existing = defaultPayment(invoice);
    if (existing) return existing;
    const payment: Payment = {
      id: id('inpay'),
      seq: seq(),
      invoice,
      intent: id('pi'),
      customer: invoice.customer,
      amount: invoice.amount,
      created: now(),
      status: 'open',
      charge: null,
      paidAt: null,
      canceledAt: null,
      processing: false,
    };
    payments.set(payment.id, payment);
    return payment;
  };
  /** Collects the invoice through its default payment. */
  const createPayment = (invoice: Invoice) => {
    const payment = finalize(invoice);
    payment.status = 'paid';
    payment.charge = id('ch');
    payment.paidAt = now();
    payment.processing = false;
    invoice.status = 'paid';
    invoice.paidAt = payment.paidAt;
    invoice.attemptCount += 1;
  };
  const createInvoice = (
    sub: Subscription,
    billingReason: Invoice['billingReason'],
  ) => {
    const invoice: Invoice = {
      id: id('in'),
      seq: seq(),
      customer: sub.customer,
      subscription: sub.id,
      itemId: sub.itemId,
      lineId: id('il'),
      line: sub.line,
      created: now(),
      billingReason,
      periodStart: sub.periodStart,
      periodEnd: sub.periodEnd,
      amount: lineAmount(sub.line),
      status: 'open',
      paidAt: null,
      attemptCount: 0,
      autoAdvance: true,
      voidedAt: null,
    };
    invoices.set(invoice.id, invoice);
    sub.latestInvoice = invoice.id;
    return invoice;
  };
  /**
   * Cancelling stops collection of the subscription's open and draft
   * invoices without ending them, as Stripe documents (ISSUE-1588).
   */
  const cancelNow = (sub: Subscription) => {
    for (const invoice of invoices.values())
      if (
        invoice.subscription === sub.id &&
        (invoice.status === 'open' || invoice.status === 'draft')
      )
        invoice.autoAdvance = false;
    const at = now();
    sub.status = 'canceled';
    sub.canceledAt = at;
    sub.endedAt = at;
    sub.cancelAt = null;
    sub.cancelAtPeriodEnd = false;
  };
  /** Runs a change to one subscription and returns its updated event. */
  const updated = <Value>(sub: Subscription, change: () => Value) => {
    const before = renderSubscription(sub);
    const value = change();
    const after = renderSubscription(sub);
    return {
      value,
      change: event(
        'customer.subscription.updated',
        after,
        previousAttributes(before, after),
      ),
    };
  };
  const advancePeriod = (sub: Subscription) => {
    sub.periodStart = sub.periodEnd;
    sub.periodEnd = sub.periodStart + period;
  };

  // --- API routes ------------------------------------------------------------

  function createSession(call: Call): Reply {
    const { params } = call;
    const line = child(child(params, 'line_items'), '0');
    if (text(params, 'mode') !== 'subscription')
      return invalid('mode', 'The world sells subscriptions only');
    if (entries(child(params, 'line_items')).length !== 1)
      return invalid('line_items', 'The world sells exactly one line item');
    const plan = plans.find((row) => row.priceId === text(line, 'price'));
    if (!plan) return missing('price', text(line, 'price') ?? '');
    const quantity = text(line, 'quantity') ?? '';
    const seats = /^[1-9][0-9]*$/.test(quantity) ? Number(quantity) : 0;
    if (seats < 1 || seats > plan.maxQuantity)
      return invalid('line_items[0][quantity]', plan.quantityRule);
    const successUrl = text(params, 'success_url');
    const cancelUrl = text(params, 'cancel_url');
    if (!successUrl || !URL.canParse(successUrl))
      return invalid('success_url', 'Not a valid URL');
    if (!cancelUrl || !URL.canParse(cancelUrl))
      return invalid('cancel_url', 'Not a valid URL');
    const uiMode = text(params, 'ui_mode') ?? 'hosted_page';
    if (uiMode !== 'hosted_page')
      return invalid('ui_mode', 'The world hosts Checkout only');
    const created = now();
    const expiresAt = Number(text(params, 'expires_at') ?? created + 86_400);
    if (!Number.isInteger(expiresAt) || expiresAt <= created)
      return invalid('expires_at', 'expires_at must be in the future');
    const customer = text(params, 'customer') ?? null;
    if (customer !== null && (customers.get(customer)?.deleted ?? true))
      return missing('customer', customer);
    const session: Session = {
      id: id('cs_test'),
      seq: seq(),
      created,
      expiresAt,
      clientReferenceId: text(params, 'client_reference_id') ?? null,
      metadata: child(params, 'metadata') ?? {},
      subscriptionMetadata:
        child(child(params, 'subscription_data'), 'metadata') ?? {},
      successUrl,
      cancelUrl,
      uiMode,
      line: { plan, quantity: seats },
      status: 'open',
      customer,
      subscription: null,
    };
    sessions.set(session.id, session);
    return ok(renderSession(session, expansions(params).size > 0));
  }
  function retrieveSession(call: Call, sessionId: string): Reply {
    const session = sessions.get(sessionId);
    if (!session) return missing('checkout.session', sessionId);
    return ok(
      renderSession(current(session), expansions(call.params).size > 0),
    );
  }
  function listSessions(call: Call): Reply {
    const within = createdFilter(call.params);
    const customer = text(call.params, 'customer');
    const rows = newestFirst(sessions.values())
      .map(current)
      .filter(
        (session) =>
          within(session.created) &&
          (customer === undefined || session.customer === customer),
      );
    return page(rows, call.params, '/v1/checkout/sessions', (session) =>
      renderSession(session, false),
    );
  }
  function expireSession(call: Call, sessionId: string): Reply {
    const session = sessions.get(sessionId);
    if (!session) return missing('checkout.session', sessionId);
    if (current(session).status !== 'open')
      return stripeError(
        400,
        `Only Checkout Sessions with a status in ["open"] can be expired.`,
      );
    session.status = 'expired';
    return ok(renderSession(session, expansions(call.params).size > 0));
  }
  function createPortal(call: Call): Reply {
    const customerId = text(call.params, 'customer') ?? '';
    const customer = customers.get(customerId);
    if (!customer || customer.deleted) return missing('customer', customerId);
    // Each plan's customers open its own configuration: Club's never edits quantity.
    const configuration = text(call.params, 'configuration') ?? '';
    const held = newestSubscription(customerId)?.line.plan;
    if (
      !plans.some((plan) => plan.portalConfigurationId === configuration) ||
      (held !== undefined && held.portalConfigurationId !== configuration)
    )
      return missing('billing portal configuration', configuration);
    const returnUrl = text(call.params, 'return_url');
    if (!returnUrl || !URL.canParse(returnUrl))
      return invalid('return_url', 'Not a valid URL');
    const suffix = id('').slice(1);
    const portal: Portal = {
      id: `bps_${suffix}`,
      customer: customerId,
      returnUrl,
      url: `https://billing.stripe.com/p/session/test_${suffix}`,
      created: now(),
    };
    portals.set(portal.url, portal);
    return ok({
      id: portal.id,
      object: 'billing_portal.session',
      configuration,
      created: portal.created,
      customer: portal.customer,
      flow: null,
      livemode: false,
      locale: null,
      on_behalf_of: null,
      return_url: portal.returnUrl,
      url: portal.url,
    });
  }
  function retrieveSubscription(_call: Call, subscriptionId: string): Reply {
    const sub = subscriptions.get(subscriptionId);
    return sub
      ? ok(renderSubscription(sub))
      : missing('subscription', subscriptionId);
  }
  function listSubscriptions(call: Call): Reply {
    const customer = text(call.params, 'customer');
    const status = text(call.params, 'status');
    const rows = newestFirst(subscriptions.values()).filter(
      (sub) =>
        (customer === undefined || sub.customer === customer) &&
        (status === 'all' ||
          (status === undefined
            ? sub.status !== 'canceled'
            : sub.status === status)),
    );
    return page(rows, call.params, '/v1/subscriptions', renderSubscription);
  }
  function cancelSubscription(_call: Call, subscriptionId: string): Reply {
    const sub = subscriptions.get(subscriptionId);
    if (!sub) return missing('subscription', subscriptionId);
    if (sub.status === 'canceled')
      return stripeError(
        400,
        `A canceled subscription can only update its cancellation_details.`,
      );
    cancelNow(sub);
    const body = renderSubscription(sub);
    deliverLater([event('customer.subscription.deleted', body)]);
    return ok(body);
  }
  /** Finalizes a draft; `auto_advance=false` leaves collection off. */
  function finalizeInvoice(call: Call, invoiceId: string): Reply {
    const invoice = invoices.get(invoiceId);
    if (!invoice) return missing('invoice', invoiceId);
    if (invoice.status !== 'draft')
      return stripeError(
        400,
        'This invoice is already finalized, you can’t re-finalize a non-draft invoice.',
      );
    if (text(call.params, 'auto_advance') === 'false')
      invoice.autoAdvance = false;
    finalize(invoice);
    const body = renderInvoice(invoice);
    deliverLater([event('invoice.finalized', body)]);
    return ok(body);
  }
  /**
   * Voids an open invoice and cancels its default payment. Stripe will not
   * void an invoice with a payment applied or in flight.
   */
  function voidInvoice(_call: Call, invoiceId: string): Reply {
    const invoice = invoices.get(invoiceId);
    if (!invoice) return missing('invoice', invoiceId);
    if (invoice.status !== 'open' && invoice.status !== 'uncollectible')
      return stripeError(
        400,
        'You can only void an invoice in open or uncollectible status.',
      );
    const payment = defaultPayment(invoice);
    if (payment && (payment.status === 'paid' || payment.processing))
      return stripeError(
        400,
        'This invoice has a payment applied or in progress and can’t be voided.',
      );
    const at = now();
    invoice.status = 'void';
    invoice.voidedAt = at;
    invoice.autoAdvance = false;
    if (payment) {
      payment.status = 'canceled';
      payment.canceledAt = at;
    }
    const body = renderInvoice(invoice);
    deliverLater([event('invoice.voided', body)]);
    return ok(body);
  }
  function retrieveInvoice(_call: Call, invoiceId: string): Reply {
    const invoice = invoices.get(invoiceId);
    return invoice ? ok(renderInvoice(invoice)) : missing('invoice', invoiceId);
  }
  function listInvoices(call: Call): Reply {
    const [customer, subscription, status] = [
      'customer',
      'subscription',
      'status',
    ].map((key) => text(call.params, key));
    const rows = newestFirst(invoices.values()).filter(
      (invoice) =>
        (customer === undefined || invoice.customer === customer) &&
        (subscription === undefined || invoice.subscription === subscription) &&
        (status === undefined || invoice.status === status),
    );
    return page(rows, call.params, '/v1/invoices', renderInvoice);
  }
  function retrievePayment(call: Call, paymentId: string): Reply {
    const payment = payments.get(paymentId);
    return payment
      ? ok(renderPayment(payment, expansions(call.params)))
      : missing('invoice_payment', paymentId);
  }
  function listPayments(call: Call): Reply {
    const invoice = text(call.params, 'invoice');
    const expand = expansions(call.params, 'data.');
    const rows = newestFirst(payments.values()).filter(
      (payment) => invoice === undefined || payment.invoice.id === invoice,
    );
    return page(rows, call.params, '/v1/invoice_payments', (payment) =>
      renderPayment(payment, expand),
    );
  }
  function createRefund(call: Call): Reply {
    const chargeId = text(call.params, 'charge') ?? '';
    const payment = [...payments.values()].find((p) => p.charge === chargeId);
    if (!payment) return missing('charge', chargeId);
    const remaining = payment.amount - chargeRefunded(chargeId);
    const amount = Number(text(call.params, 'amount') ?? remaining);
    if (!Number.isInteger(amount) || amount < 1 || amount > remaining)
      return invalid('amount', 'Refund amount exceeds the charge');
    const refund: Refund = {
      id: id('re'),
      seq: seq(),
      charge: chargeId,
      intent: payment.intent,
      customer: payment.customer,
      amount,
      created: now(),
      metadata: child(call.params, 'metadata') ?? {},
    };
    refunds.set(refund.id, refund);
    const body = renderRefund(refund);
    deliverLater([event('refund.created', body)]);
    return ok(body);
  }
  function retrieveRefund(_call: Call, refundId: string): Reply {
    const refund = refunds.get(refundId);
    return refund ? ok(renderRefund(refund)) : missing('refund', refundId);
  }
  function listRefunds(call: Call): Reply {
    const charge = text(call.params, 'charge');
    const rows = newestFirst(refunds.values()).filter(
      (refund) => charge === undefined || refund.charge === charge,
    );
    return page(rows, call.params, '/v1/refunds', renderRefund);
  }
  function retrieveCustomer(_call: Call, customerId: string): Reply {
    const customer = customers.get(customerId);
    return customer
      ? ok(renderCustomer(customer))
      : missing('customer', customerId);
  }
  /** Deleting a customer cancels its live subscriptions, as Stripe does. */
  function deleteCustomer(_call: Call, customerId: string): Reply {
    const customer = customers.get(customerId);
    if (!customer || customer.deleted) return missing('customer', customerId);
    const ended = newestFirst(subscriptions.values())
      .filter((sub) => sub.customer === customerId && sub.status !== 'canceled')
      .map((sub) => {
        cancelNow(sub);
        return event('customer.subscription.deleted', renderSubscription(sub));
      });
    const deletedEvent = event('customer.deleted', {
      ...renderCustomer(customer),
    });
    customer.deleted = true;
    deliverLater([...ended, deletedEvent]);
    return ok(renderCustomer(customer));
  }

  const routes: readonly (readonly [
    string,
    RegExp,
    (call: Call, id: string) => Reply,
  ])[] = [
    ['POST', /^\/v1\/checkout\/sessions$/, createSession],
    ['GET', /^\/v1\/checkout\/sessions$/, listSessions],
    ['GET', /^\/v1\/checkout\/sessions\/([^/]+)$/, retrieveSession],
    ['POST', /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/, expireSession],
    ['POST', /^\/v1\/billing_portal\/sessions$/, createPortal],
    ['GET', /^\/v1\/subscriptions$/, listSubscriptions],
    ['GET', /^\/v1\/subscriptions\/([^/]+)$/, retrieveSubscription],
    ['DELETE', /^\/v1\/subscriptions\/([^/]+)$/, cancelSubscription],
    ['GET', /^\/v1\/invoices$/, listInvoices],
    ['GET', /^\/v1\/invoices\/([^/]+)$/, retrieveInvoice],
    ['POST', /^\/v1\/invoices\/([^/]+)\/finalize$/, finalizeInvoice],
    ['POST', /^\/v1\/invoices\/([^/]+)\/void$/, voidInvoice],
    ['GET', /^\/v1\/invoice_payments$/, listPayments],
    ['GET', /^\/v1\/invoice_payments\/([^/]+)$/, retrievePayment],
    ['POST', /^\/v1\/refunds$/, createRefund],
    ['GET', /^\/v1\/refunds$/, listRefunds],
    ['GET', /^\/v1\/refunds\/([^/]+)$/, retrieveRefund],
    ['GET', /^\/v1\/customers\/([^/]+)$/, retrieveCustomer],
    ['DELETE', /^\/v1\/customers\/([^/]+)$/, deleteCustomer],
  ];

  function route(call: Call, authorization: string | null, key: string | null) {
    if (authorization !== `Bearer ${config.secretKey}`)
      return stripeError(401, 'Invalid API Key provided');
    for (const [method, pattern, handle] of routes) {
      const match = pattern.exec(call.path);
      if (method !== call.method || !match) continue;
      const replayKey = key === null ? null : `${call.path} ${key}`;
      const sent = JSON.stringify(call.params);
      const replay = replayKey === null ? undefined : replays.get(replayKey);
      // Stripe answers a reused key with the first result, and refuses a
      // reuse whose parameters changed.
      if (replay)
        return replay.sent === sent
          ? replay.reply
          : stripeError(
              400,
              'Keys for idempotent requests can only be used with the same parameters they were first used with.',
              { code: 'idempotency_key_in_use' },
            );
      const reply = handle(call, decodeURIComponent(match[1] ?? ''));
      // Only a request that executed is saved: a validation refusal is not.
      if (replayKey !== null && call.method === 'POST' && reply.status < 400)
        replays.set(replayKey, { sent, reply });
      return reply;
    }
    return stripeError(
      404,
      `Unrecognized request URL (${call.method}: ${call.path}).`,
    );
  }

  async function answer(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    requests.push(`${method} ${url.pathname}`);
    const params = parseParams(url.searchParams);
    const body = await request.text();
    if (body !== '') parseParams(new URLSearchParams(body), params);
    const reply = route(
      { method, path: url.pathname, params },
      request.headers.get('authorization'),
      request.headers.get('idempotency-key'),
    );
    return Response.json(reply.body, {
      status: reply.status,
      headers: { 'request-id': `req_world${requests.length}` },
    });
  }

  const refuse: typeof fetch = Object.assign(
    async (resource: Parameters<typeof fetch>[0]) => {
      throw new Error(
        `The Stripe test world has no downstream for ${resource instanceof Request ? resource.url : String(resource)}`,
      );
    },
    { preconnect: () => {} },
  );
  const downstream = input.downstream ?? refuse;
  const worldFetch: typeof fetch = Object.assign(
    (resource: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = resource instanceof Request ? resource.url : String(resource);
      // Only a Stripe request is read here; anything else passes on untouched.
      return URL.canParse(url) && new URL(url).hostname === stripeHost
        ? answer(new Request(resource, init))
        : downstream(resource, init);
    },
    { preconnect: () => {} },
  );

  // --- Scenario verbs ----------------------------------------------------------

  async function pay(sessionId: string): Events {
    const session = sessions.get(sessionId);
    if (!session || current(session).status !== 'open')
      throw new Error(`Stripe world: ${sessionId} is not an open Checkout`);
    const at = now();
    const customerId = session.customer ?? id('cus');
    if (!customers.has(customerId))
      customers.set(customerId, {
        id: customerId,
        created: at,
        deleted: false,
      });
    const sub: Subscription = {
      id: id('sub'),
      seq: seq(),
      customer: customerId,
      created: at,
      itemId: id('si'),
      line: session.line,
      metadata: session.subscriptionMetadata,
      status: 'active',
      periodStart: at,
      periodEnd: at + period,
      latestInvoice: null,
      cancelAtPeriodEnd: false,
      cancelAt: null,
      canceledAt: null,
      endedAt: null,
    };
    subscriptions.set(sub.id, sub);
    const invoice = createInvoice(sub, 'subscription_create');
    createPayment(invoice);
    session.status = 'complete';
    session.customer = customerId;
    session.subscription = sub.id;
    return deliverAll([
      event('checkout.session.completed', renderSession(session, false)),
      event('customer.subscription.created', renderSubscription(sub)),
      event('invoice.paid', renderInvoice(invoice)),
    ]);
  }

  /** The renewal Stripe holds as a draft for this subscription, if one was begun. */
  const heldRenewal = (sub: Subscription) => {
    const invoice =
      sub.latestInvoice === null ? undefined : invoices.get(sub.latestInvoice);
    return invoice?.status === 'draft' ? invoice : null;
  };
  /** The renewal invoice for the period after the current one ends. */
  const renewalOf = (sub: Subscription, action: string) => {
    if (sub.status === 'canceled')
      throw new Error(`Stripe world: ${sub.id} is canceled and does not renew`);
    const held = heldRenewal(sub);
    if (held) return held;
    requirePeriodOver(sub, action);
    if (sub.status !== 'active' || sub.cancelAtPeriodEnd)
      throw new Error(`Stripe world: ${sub.id} does not renew`);
    advancePeriod(sub);
    return createInvoice(sub, 'subscription_cycle');
  };

  async function beginRenewal(customerId: string): Events {
    const sub = requireSubscription(customerId);
    if (heldRenewal(sub))
      throw new Error(`Stripe world: ${sub.id} already holds a renewal`);
    const { change } = updated(sub, () => {
      renewalOf(sub, 'begin a renewal').status = 'draft';
    });
    return deliverAll([change]);
  }

  async function renew(customerId: string): Events {
    const sub = requireSubscription(customerId);
    const { change, value: invoice } = updated(sub, () => {
      const renewal = renewalOf(sub, 'renew');
      renewal.status = 'open';
      createPayment(renewal);
      return renewal;
    });
    return deliverAll([event('invoice.paid', renderInvoice(invoice)), change]);
  }

  async function failRenewal(customerId: string): Events {
    const sub = requireSubscription(customerId);
    const { change, value: invoice } = updated(sub, () => {
      const renewal = renewalOf(sub, 'fail a renewal');
      finalize(renewal);
      renewal.attemptCount = 1;
      sub.status = 'past_due';
      return renewal;
    });
    return deliverAll([
      event('invoice.payment_failed', renderInvoice(invoice)),
      change,
    ]);
  }

  const openRenewal = (sub: Subscription) => {
    const invoice =
      sub.latestInvoice === null ? undefined : invoices.get(sub.latestInvoice);
    if (invoice?.status !== 'open')
      throw new Error(`Stripe world: ${sub.id} has no open renewal`);
    return invoice;
  };

  async function recover(customerId: string): Events {
    const sub = requireSubscription(customerId);
    if (sub.status !== 'past_due')
      throw new Error(`Stripe world: ${sub.id} is not past due`);
    const invoice = openRenewal(sub);
    const { change } = updated(sub, () => {
      createPayment(invoice);
      sub.status = 'active';
    });
    return deliverAll([event('invoice.paid', renderInvoice(invoice)), change]);
  }

  async function cancelAtPeriodEnd(customerId: string): Events {
    const sub = requireSubscription(customerId);
    if (sub.status === 'canceled')
      throw new Error(`Stripe world: ${sub.id} is already canceled`);
    return deliverAll([
      updated(sub, () => {
        sub.cancelAtPeriodEnd = true;
        sub.cancelAt = sub.periodEnd;
        sub.canceledAt = now();
      }).change,
    ]);
  }

  async function keep(customerId: string): Events {
    const sub = requireSubscription(customerId);
    if (sub.status === 'canceled' || !sub.cancelAtPeriodEnd)
      throw new Error(`Stripe world: ${sub.id} is not ending`);
    return deliverAll([
      updated(sub, () => {
        sub.cancelAtPeriodEnd = false;
        sub.cancelAt = null;
        sub.canceledAt = null;
      }).change,
    ]);
  }

  async function endPeriod(customerId: string): Events {
    const sub = requireSubscription(customerId);
    requirePeriodOver(sub, 'end');
    if (sub.status === 'canceled' || !sub.cancelAtPeriodEnd)
      throw new Error(`Stripe world: ${sub.id} is not set to end`);
    sub.status = 'canceled';
    sub.endedAt = sub.periodEnd;
    return deliverAll([
      event('customer.subscription.deleted', renderSubscription(sub)),
    ]);
  }

  /**
   * A retry of the open renewal is in flight (processing): its invoice
   * cannot be voided until it lands, as collectOpenInvoice then does.
   */
  function beginCollection(customerId: string) {
    const invoice = newestFirst(invoices.values()).find(
      (row) => row.customer === customerId && row.status === 'open',
    );
    if (!invoice)
      throw new Error(`Stripe world: ${customerId} has no open invoice`);
    finalize(invoice).processing = true;
  }

  async function collectOpenInvoice(customerId: string): Events {
    const sub = requireSubscription(customerId);
    if (sub.status !== 'canceled')
      throw new Error(`Stripe world: ${sub.id} is live; use recover`);
    const invoice = newestFirst(invoices.values()).find(
      (row) => row.customer === customerId && row.status === 'open',
    );
    if (!invoice)
      throw new Error(`Stripe world: ${customerId} has no open invoice`);
    createPayment(invoice);
    return deliverAll([event('invoice.paid', renderInvoice(invoice))]);
  }

  // --- Observation -------------------------------------------------------------

  function openCheckout(url: string) {
    if (!URL.canParse(url)) return null;
    const parsed = new URL(url);
    const target = `${parsed.origin}${parsed.pathname}`;
    const session = [...sessions.values()].find(
      (row) => hostedCheckoutUrl(row.id) === target,
    );
    return session && current(session).status === 'open'
      ? {
          sessionId: session.id,
          amount: lineAmount(session.line),
          quantity: session.line.quantity,
          successUrl: session.successUrl,
          cancelUrl: session.cancelUrl,
        }
      : null;
  }
  function portalCustomer(url: string) {
    const portal = portals.get(url);
    return portal
      ? { customerId: portal.customer, returnUrl: portal.returnUrl }
      : null;
  }
  async function settled(): Events {
    let pending: Promise<void>;
    do {
      pending = backgroundWork;
      await pending;
    } while (pending !== backgroundWork);
    if (backgroundFailure !== null) throw backgroundFailure;
    return [...background];
  }

  return {
    fetch: worldFetch,
    config,
    openCheckout,
    portalCustomer,
    subscriptionOf: (customerId) => newestSubscription(customerId)?.id ?? null,
    calls: () => [...requests],
    refundsOf: (customerId) =>
      [...refunds.values()]
        .filter((refund) => refund.customer === customerId)
        .map(({ id, amount }) => ({ id, amount })),
    customerDeleted: (customerId) =>
      customers.get(customerId)?.deleted ?? false,
    customerIds: () => [...customers.keys()],
    deliveryFailures: () => [...failures],
    settled,
    pay,
    renew,
    beginRenewal,
    failRenewal,
    recover,
    cancelAtPeriodEnd,
    keep,
    endPeriod,
    collectOpenInvoice,
    beginCollection,
    invoiceVoided: (invoiceId) => invoices.get(invoiceId)?.status === 'void',
    invoicesOf: (customerId) =>
      newestFirst(invoices.values())
        .filter((invoice) => invoice.customer === customerId)
        .map(({ id, status }) => ({ id, status })),
  };
}

function hostedCheckoutUrl(sessionId: string) {
  return `https://checkout.stripe.com/c/pay/${sessionId}`;
}
