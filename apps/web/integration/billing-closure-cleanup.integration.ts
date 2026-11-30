import { assert, setupRitewayBun, test } from 'riteway/bun';
import { requireTestServices } from '@daisy/config';
import { instantMs } from '@daisy/clock';
import {
  CLEANS_UP_WITHIN_MS,
  cleanedUp,
  cleanedUpAtStripe,
  closureCleanupAtStripe,
  iso,
  withBillingJourney,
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
        const subscription = world.subscriptionOf(customer!);
        const closedAt = await close();
        startCleanup();
        /** Waits for the cleanup to make `call` after the call at `after`. */
        const calledAfter = async (call: string, after: number) => {
          const started = performance.now();
          while (performance.now() - started < CLEANS_UP_WITHIN_MS) {
            const at = world.calls().indexOf(call, after);
            if (at >= 0) return at;
            await Bun.sleep(100);
          }
          throw Error(
            `closure: no ${call}; Stripe calls: ${world.calls().join(', ')}`,
          );
        };
        const cancelled = await calledAfter(
          `DELETE /v1/subscriptions/${subscription}`,
          0,
        );
        // The invoice pass reads each invoice's payments; its first read after
        // the cancellation is the pass under way.
        await calledAfter('GET /v1/invoice_payments', cancelled);
        await passed(iso(instantMs(closedAt) + 1_000));
        await world.collectOpenInvoice(customer!);
        await cleanedUp(world, customer!);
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
