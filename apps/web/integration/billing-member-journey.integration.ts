import { assert, setupRitewayBun, test } from 'riteway/bun';
import { requireTestServices } from '@daisy/config';
import { instantMs } from '@daisy/clock';
import {
  PERIOD_MS,
  SETTLES_WITHIN_MS,
  cleanedUp,
  cleanedUpAtStripe,
  closureCleanupAtStripe,
  iso,
  withBillingJourney,
} from './billing-journey.test-support';

setupRitewayBun();
requireTestServices(process.env);

/**
 * LAUNCH-4.3: one member's whole money journey, in order, against the Stripe
 * test world (`billing-journey.test-support.ts`). After each step the
 * member's own billing state (`/api/billing/settings`) is asserted, which is
 * what the billing page shows. The journey ends with closure while a renewal
 * is open and Stripe's retry collecting it before the cleanup starts; the
 * other ordering is `billing-closure-cleanup.integration.ts` (LAUNCH-15.2).
 */
const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
const JOURNEY_TIMEOUT_MS = 900_000;

test(
  'a member buys Premium at $10, renews, fails and recovers a renewal, cancels, ends, and closes their account, each step showing its billing state',
  async () =>
    withBillingJourney(
      async ({
        sql,
        member,
        world,
        routes,
        form,
        settled,
        passed,
        close,
        startCleanup,
      }) => {
        // 1. The offer: a free member, nothing paid, checkout open.
        const offer = await settled('offer', (view) => view.plan === 'free');
        assert({
          given: 'a free member with checkout open',
          should:
            'show the free plan with Premium on offer and nothing to manage',
          actual: offer.view,
          expected: {
            plan: 'free',
            checkoutAvailable: true,
            manageAvailable: false,
          },
        });

        // 2. Checkout: the member's form posts, Daisy sends them to hosted Checkout.
        const checkout = await routes.checkout.POST(
          form('/api/billing/checkout'),
        );
        const hosted = checkout.headers.get('location') ?? '';
        const session = world.openCheckout(hosted);
        assert({
          given: 'Get Premium posted from the billing page',
          should:
            'answer 303 to the hosted Checkout of a session selling USD 10 a month, returning to billing',
          actual: [
            checkout.status,
            /^https:\/\/checkout\.stripe\.com\/[a-z]\/pay\/cs_test_/.test(
              hosted,
            ),
            session?.amount,
            session && new URL(session.successUrl).pathname,
            session && new URL(session.cancelUrl).pathname,
          ],
          expected: [303, true, 1000, '/settings/billing', '/settings/billing'],
        });

        // 3. Paid with 4242: Premium settles from the signed events alone.
        const paidAt = Date.now();
        await world.pay(session!.sessionId);
        const premium = await settled('pay', (view) => view.plan === 'premium');
        const renewsAt =
          premium.view.plan === 'premium' ? premium.view.renewsAt : '';
        assert({
          given: 'the hosted Checkout paid',
          should:
            'show Premium at $10 renewing one period on, managed in the Portal, within seconds',
          actual: [
            premium.view.plan === 'premium' && premium.view.priceMinor,
            premium.view.plan === 'premium' && premium.view.manageAvailable,
            Math.abs(instantMs(renewsAt) - paidAt - PERIOD_MS) < 5_000,
            premium.ms < SETTLES_WITHIN_MS,
          ],
          expected: [1000, true, true, true],
        });

        // 4. The Portal: Manage billing opens the member's own Portal session.
        const portal = await routes.portal.POST(form('/api/billing/portal'));
        const portalUrl = portal.headers.get('location') ?? '';
        const owner = world.portalCustomer(portalUrl);
        assert({
          given: 'Manage billing posted by the paying member',
          should:
            'answer 303 to their Customer Portal session, which returns to billing',
          actual: [
            portal.status,
            /^https:\/\/billing\.stripe\.com\/p\/session\//.test(portalUrl),
            owner && new URL(owner.returnUrl).pathname,
          ],
          expected: [303, true, '/settings/billing'],
        });
        const customer = owner!.customerId;

        // 5. Renewal: at the period's end Stripe charges the card again.
        await passed(renewsAt);
        // Stripe first holds the renewal as a draft for about an hour (LAUNCH-4.11).
        await world.beginRenewal(customer);
        const held = (
          await settled(
            'draft',
            (view) =>
              view.plan === 'renewing' && view.periodEndedAt === renewsAt,
          )
        ).view;
        // Premium is kept, not just shown: the due renewal's grace is granted.
        const keptUntil = async () => {
          const started = performance.now();
          while (performance.now() - started < SETTLES_WITHIN_MS) {
            const [row] =
              await sql`select max(expires_at) as until from account_entitlement_grants
          where user_id=${member.userId} and source='subscription' and entitlement='round_analysis'`;
            const until = row?.until as Date | null;
            if (until && until.getTime() > instantMs(renewsAt)) return until;
            await Bun.sleep(250);
          }
          throw Error(`draft: Premium not kept past ${renewsAt}`);
        };
        const kept = await keptUntil();
        assert({
          given:
            'the period over and Stripe still holding the renewal as a draft',
          should:
            'show the renewal in progress and keep Premium for the seven days a renewal has',
          actual: [held, kept.toISOString()],
          expected: [
            {
              plan: 'renewing',
              periodEndedAt: renewsAt,
              priceMinor: 1000,
              manageAvailable: true,
            },
            iso(instantMs(renewsAt) + sevenDaysMs),
          ],
        });
        await world.renew(customer);
        const renewed = await settled(
          'renew',
          (view) => view.plan === 'premium' && view.renewsAt !== renewsAt,
        );
        const nextRenewal =
          renewed.view.plan === 'premium' ? renewed.view.renewsAt : '';
        assert({
          given: 'the renewal paid at the period end',
          should: 'show Premium renewing a period later',
          actual: instantMs(nextRenewal) - instantMs(renewsAt),
          expected: PERIOD_MS,
        });

        // 6. A failed renewal: payment due, Premium kept for seven days (DEC-364).
        await passed(nextRenewal);
        await world.failRenewal(customer);
        const due = await settled(
          'fail',
          (view) => view.plan === 'payment-due',
        );
        assert({
          given: 'the next renewal charged and declined',
          should:
            'show the payment due, with Premium kept until seven days after the paid-through instant',
          actual: due.view,
          expected: {
            plan: 'payment-due',
            graceEndsAt: iso(instantMs(nextRenewal) + sevenDaysMs),
            priceMinor: 1000,
            manageAvailable: true,
          },
        });

        // 7. Recovery: the card updated in the Portal, the open invoice paid.
        await world.recover(customer);
        const recovered = await settled(
          'recover',
          (view) => view.plan === 'premium',
        );
        const recoveredRenewal =
          recovered.view.plan === 'premium' ? recovered.view.renewsAt : '';
        assert({
          given: 'the failed renewal paid after the card was updated',
          should: 'show Premium renewing at the end of the recovered period',
          actual: instantMs(recoveredRenewal) - instantMs(nextRenewal),
          expected: PERIOD_MS,
        });

        // 8. Cancel in the Portal: kept until the period ends.
        await world.cancelAtPeriodEnd(customer);
        const cancelled = await settled(
          'cancel',
          (view) => view.plan === 'cancelled',
        );
        assert({
          given: 'Premium cancelled in the Portal',
          should: 'show it cancelled and kept until the paid period ends',
          actual: cancelled.view,
          expected: {
            plan: 'cancelled',
            endsAt: recoveredRenewal,
            priceMinor: 1000,
            manageAvailable: true,
          },
        });

        // 9. The period ends: Stripe ends the subscription; Premium has ended.
        await passed(recoveredRenewal);
        await world.endPeriod(customer);
        // Ended at the period end at once; Get Premium returns once Stripe's
        // cancellation is observed (the subscription no longer holds the seat).
        const ended = await settled(
          'end',
          (view) => view.plan === 'ended' && view.checkoutAvailable,
        );
        assert({
          given: 'the cancelled subscription ended by Stripe at its period end',
          should:
            'say Premium ended at that instant and offer it again, with the Portal still there',
          actual: ended.view,
          expected: {
            plan: 'ended',
            endedAt: recoveredRenewal,
            owed: false,
            checkoutAvailable: true,
            manageAvailable: true,
          },
        });

        // 10. Bought again; a renewal fails; the account closes with it unpaid.
        const again = await routes.checkout.POST(form('/api/billing/checkout'));
        const second = world.openCheckout(again.headers.get('location') ?? '');
        await world.pay(second!.sessionId);
        const rebought = await settled(
          'buy again',
          (view) => view.plan === 'premium',
        );
        const secondRenewal =
          rebought.view.plan === 'premium' ? rebought.view.renewsAt : '';
        await passed(secondRenewal);
        await world.failRenewal(customer);
        await settled('fail again', (view) => view.plan === 'payment-due');
        const subscription = world.subscriptionOf(customer);
        const closedAt = await close();
        // 11. Stripe's retry collects the open renewal just after the member
        // closed; then the closure's vendor cleanup runs and must refund it.
        await passed(iso(instantMs(closedAt) + 1_000));
        await world.recover(customer);
        const deadline = startCleanup();
        await cleanedUp(world, customer, deadline);
        assert({
          given:
            'the paying member closing their account, and a Stripe retry collecting the open renewal just after',
          should:
            'cancel the subscription, refund the payment that came after closure once and in full, then delete the Stripe customer',
          actual: closureCleanupAtStripe(world, customer, subscription),
          expected: cleanedUpAtStripe,
        });
      },
    ),
  // Five period boundaries in real database time, each settled through the
  // woken billing loops, then the closure's cleanup: well past the suite
  // default (createTestApp's 30 s).
  JOURNEY_TIMEOUT_MS,
);
