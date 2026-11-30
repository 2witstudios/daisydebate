import { assert, setupRitewayBun, test } from 'riteway/bun';
import { requireTestServices } from '@daisy/config';
import { instantMs } from '@daisy/clock';
import {
  byCleanupDeadline,
  cleanedUp,
  cleanedUpAtStripe,
  closureCleanupAtStripe,
  iso,
  withBillingJourney,
  type World,
} from './billing-journey.test-support';

setupRitewayBun();
requireTestServices(process.env);

/**
 * LAUNCH-15.2: the closure ordering the member journey does not walk. The
 * account closes with a renewal open, the cleanup starts at once, cancels the
 * subscription and begins its invoice pass, and only then does Stripe
 * collect the open invoice. The cleanup must still refund that payment once
 * and in full, then delete the Stripe customer (ISSUE-1584).
 */
const CLOSURE_TIMEOUT_MS = 600_000;

test(
  'a member closes with a renewal open and Stripe collects it after the cleanup cancelled and began its invoice pass',
  async () =>
    withBillingJourney(
      async ({ world, routes, form, settled, passed, close, startCleanup }) => {
        const checkout = await routes.checkout.POST(
          form('/api/billing/checkout'),
        );
        const session = world.openCheckout(
          checkout.headers.get('location') ?? '',
        );
        await world.pay(session!.sessionId);
        const premium = await settled('pay', (view) => view.plan === 'premium');
        const renewsAt =
          premium.view.plan === 'premium' ? premium.view.renewsAt : '';
        const [customer] = world.customerIds();
        await passed(renewsAt);
        await world.failRenewal(customer!);
        await settled('fail', (view) => view.plan === 'payment-due');
        // Stripe's retry is in flight at closure, so the renewal cannot be
        // voided (ISSUE-1588) and its payment lands mid-pass.
        world.beginCollection(customer!);
        const subscription = world.subscriptionOf(customer!);
        const closedAt = await close();
        const deadline = startCleanup();
        /** The index of the cleanup's first `call` after the call at `after`. */
        const calledAfter = (call: string, after: number) =>
          byCleanupDeadline(world, deadline, `no ${call}`, () => {
            const at = world.calls().indexOf(call, after);
            return at >= 0 ? at : null;
          });
        const cancelled = await calledAfter(
          `DELETE /v1/subscriptions/${subscription}`,
          0,
        );
        // The invoice pass reads each invoice's payments; its first read after
        // the cancellation is the pass under way.
        await calledAfter('GET /v1/invoice_payments', cancelled);
        await passed(iso(instantMs(closedAt) + 1_000));
        await world.collectOpenInvoice(customer!);
        await cleanedUp(world, customer!, deadline);
        assert({
          given:
            'the account closed with a renewal open, and Stripe collecting it after the cleanup cancelled the subscription and began its invoice pass',
          should:
            'refund that payment once and in full, then delete the Stripe customer',
          actual: closureCleanupAtStripe(world, customer!, subscription!),
          expected: cleanedUpAtStripe,
        });
      },
    ),
  CLOSURE_TIMEOUT_MS,
);

/** What a finished cleanup of an uncollected renewal leaves at Stripe (ISSUE-1588). */
const uncollectedAtStripe = (
  world: World,
  customer: string,
  subscription: string | null,
  renewal: string,
) => {
  const calls = world.calls();
  return {
    cancelled: calls.includes(`DELETE /v1/subscriptions/${subscription}`),
    voided: world.invoiceVoided(renewal),
    voidedBeforeDelete:
      calls.indexOf(`POST /v1/invoices/${renewal}/void`) <
      calls.indexOf(`DELETE /v1/customers/${customer}`),
    refunds: world.refundsOf(customer).map(({ amount }) => amount),
    deleted: world.customerDeleted(customer),
  };
};
const uncollectedCleanedUp = {
  cancelled: true,
  voided: true,
  voidedBeforeDelete: true,
  refunds: [],
  deleted: true,
};

test(
  'a member closes with a draft renewal Stripe never finalizes, and the cleanup still deletes the Stripe customer (ISSUE-1588)',
  async () =>
    withBillingJourney(
      async ({ world, routes, form, settled, passed, close, startCleanup }) => {
        const checkout = await routes.checkout.POST(
          form('/api/billing/checkout'),
        );
        const session = world.openCheckout(
          checkout.headers.get('location') ?? '',
        );
        await world.pay(session!.sessionId);
        const premium = await settled('pay', (view) => view.plan === 'premium');
        const renewsAt =
          premium.view.plan === 'premium' ? premium.view.renewsAt : '';
        const [customer] = world.customerIds();
        await passed(renewsAt);
        // Stripe holds the renewal as a draft; the member closes inside that hour.
        await world.beginRenewal(customer!);
        const renewal = world.invoicesOf(customer!)[0]!.id;
        const subscription = world.subscriptionOf(customer!);
        await close();
        const deadline = startCleanup();
        await byCleanupDeadline(world, deadline, 'customer deletion', () =>
          world.customerDeleted(customer!),
        );
        await world.settled();
        assert({
          given:
            'the account closed while its renewal was a draft, which the cancel leaves uncollected for ever',
          should:
            'finalize it without collection, void it, refund nothing, then delete the Stripe customer',
          actual: {
            ...uncollectedAtStripe(world, customer!, subscription, renewal),
            finalized: world
              .calls()
              .includes(`POST /v1/invoices/${renewal}/finalize`),
          },
          expected: { ...uncollectedCleanedUp, finalized: true },
        });
      },
    ),
  CLOSURE_TIMEOUT_MS,
);

test(
  'a member closes with a failed renewal Stripe never collects, and the cleanup still deletes the Stripe customer (ISSUE-1588)',
  async () =>
    withBillingJourney(
      async ({ world, routes, form, settled, passed, close, startCleanup }) => {
        const checkout = await routes.checkout.POST(
          form('/api/billing/checkout'),
        );
        const session = world.openCheckout(
          checkout.headers.get('location') ?? '',
        );
        await world.pay(session!.sessionId);
        const premium = await settled('pay', (view) => view.plan === 'premium');
        const renewsAt =
          premium.view.plan === 'premium' ? premium.view.renewsAt : '';
        const [customer] = world.customerIds();
        await passed(renewsAt);
        await world.failRenewal(customer!);
        await settled('fail', (view) => view.plan === 'payment-due');
        const renewal = world.invoicesOf(customer!)[0]!.id;
        const subscription = world.subscriptionOf(customer!);
        await close();
        const deadline = startCleanup();
        await byCleanupDeadline(world, deadline, 'customer deletion', () =>
          world.customerDeleted(customer!),
        );
        await world.settled();
        assert({
          given:
            'the account closed with its renewal open after a failed charge, which the cancel leaves uncollected for ever',
          should: 'void it, refund nothing, then delete the Stripe customer',
          actual: uncollectedAtStripe(world, customer!, subscription, renewal),
          expected: uncollectedCleanedUp,
        });
      },
    ),
  CLOSURE_TIMEOUT_MS,
);
