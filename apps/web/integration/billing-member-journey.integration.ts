import { hostWaits } from '@daisy/worker/host';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { requireTestServices } from '@daisy/config';
import { admitParticipants } from '@daisy/db/testing';
import { createId } from '@paralleldrive/cuid2';
import { addMs, instantMs, systemClock } from '@daisy/clock';
import { noopErrorReporter } from '@daisy/observability';
import { createTestApp, removeAccount, withSql } from './fixtures';
import { composer } from '../src/server/composition.test-support';
import { createWorkWakes } from '../src/server/work-wakes';
import { silentLogger } from '../src/server/test-loggers.test-support';
import { composeBillingRoutes } from '../src/features/billing/native-composition';
import { createBillingNativeResolver } from '../src/features/billing/native-resolver';
import { billingWebhookComposition } from '../src/features/billing/composition';
import { startBillingCleanup } from '../src/features/billing/cleanup-worker';
import { startBillingPurchases } from '../src/features/billing/purchases-worker';
import { startBillingRefunds } from '../src/features/billing/refunds-worker';
import { startBillingSubscriptions } from '../src/features/billing/subscriptions-worker';
import type { BillingSettings } from '../src/features/billing/settings-view';
import { eraseAccount } from '../src/features/account/data-rights/composition';
import {
  createStripeTestWorld,
  stripeWorldConfig,
} from '../src/features/billing/stripe-test-world.test-support';

setupRitewayBun();
requireTestServices(process.env);

/**
 * LAUNCH-4.3: one member's whole money journey, in order, against the Stripe
 * test world: the real billing routes, the real billing loops woken by the
 * billing work kind, real webhook verification and PostgreSQL. After each
 * step the member's own billing state (`/api/billing/settings`) is asserted,
 * which is what the billing page shows. The world's periods last
 * `PERIOD_MS`, so each period boundary is reached in real database time.
 * Only the member boundary is injected (the route's sign-in gate is proven
 * elsewhere); release authority, purchase admission and every vendor read
 * are the production ones.
 */
/** A settled state must appear within this, with the loops woken by receipts. */
const SETTLES_WITHIN_MS = 15_000;
/**
 * A period holds the most settles any one period carries (failed renewal,
 * recovery and cancel; or the draft hour, its grace and the renewal), with
 * room for delivery: a slow pass cannot cross the next boundary.
 */
const PERIOD_MS = 4 * SETTLES_WITHIN_MS;
const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
const JOURNEY_TIMEOUT_MS = 900_000;
/**
 * Closure's vendor cleanup is a privacy job: a stage that meets a payment
 * still settling waits out its own retry back-off (60 s, doubling) before
 * the customer is deleted.
 */
const CLEANS_UP_WITHIN_MS = 240_000;
const iso = (ms: number) => new Date(ms).toISOString();

type Sql = Parameters<Parameters<typeof withSql>[0]>[0];
/** Every public table's row count, in one statement (ISSUE-192: a suite leaves no rows). */
const rowCounts = async (sql: Sql): Promise<ReadonlyMap<string, number>> =>
  new Map(
    (
      (await sql`select relname as name,
        (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', relname), false, true, '')))[1]::text::int as n
        from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`) as {
        name: string;
        n: number;
      }[]
    ).map(({ name, n }) => [name, n]),
  );

test(
  'a member buys Premium at $10, renews, fails and recovers a renewal, cancels, ends, and closes their account, each step showing its billing state',
  async () =>
    withSql(async (sql) => {
      const { app, origin } = createTestApp({
        STRIPE_SECRET_KEY: stripeWorldConfig.secretKey,
        STRIPE_WEBHOOK_SECRET: stripeWorldConfig.webhookSecret,
        STRIPE_PREMIUM_PRICE_ID: stripeWorldConfig.premiumPriceId,
        STRIPE_PORTAL_CONFIGURATION_ID: stripeWorldConfig.portalConfigurationId,
        // Launch configuration: beta access no longer counts as Premium.
        PREMIUM_BETA_GRANT: 'false',
        LOG_LEVEL: 'silent',
      });
      let webhook: (request: Request) => Promise<Response> = async () =>
        new Response(null, { status: 503 });
      const world = createStripeTestWorld({
        clock: systemClock,
        ids: createId,
        periodMs: PERIOD_MS,
        deliver: (request) => webhook(request),
      });
      webhook = composer(app, world.fetch)(billingWebhookComposition).POST;

      const member = { userId: createId(), actorId: createId() };
      const instanceId = createId();
      const before = await rowCounts(sql);
      let customer: string | null = null;
      /** premium-checkout's stored state before the journey opened it: null when unset, undefined until read. */
      let flagBefore: string | null | undefined = undefined;
      const teardownFailures: unknown[] = [];
      const routes = composeBillingRoutes({
        boundary: {
          logger: silentLogger,
          reporter: noopErrorReporter,
          origin: () => origin,
          identify: async () => ({
            state: 'member',
            username: member.userId,
            principal: { kind: 'user', ...member },
          }),
          limiter: () => ({
            consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
          }),
        },
        runtime: () => createBillingNativeResolver()(app, world.fetch),
      });
      const form = (path: string) =>
        new Request(`${origin}${path}`, {
          method: 'POST',
          headers: {
            origin,
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: '',
        });
      const settings = async (): Promise<BillingSettings> => {
        const response = await routes.settings.GET(
          new Request(`${origin}/api/billing/settings`, {
            headers: { origin },
          }),
        );
        if (response.status !== 200)
          throw Error(`billing settings answered ${response.status}`);
        return (await response.json()) as BillingSettings;
      };
      /** Reads the member's state until `wanted`, or fails naming the last state and the vendor calls. */
      const settled = async (
        step: string,
        wanted: (view: BillingSettings) => boolean,
      ): Promise<{ readonly view: BillingSettings; readonly ms: number }> => {
        const started = performance.now();
        let last: BillingSettings | null = null;
        while (performance.now() - started < SETTLES_WITHIN_MS) {
          last = await settings();
          if (wanted(last))
            return { view: last, ms: performance.now() - started };
          await Bun.sleep(250);
        }
        throw Error(
          `${step}: still ${JSON.stringify(last)} after ${SETTLES_WITHIN_MS} ms; refused deliveries: ${world.deliveryFailures().join('; ') || 'none'}; Stripe calls: ${world.calls().join(', ')}`,
        );
      };
      /** Waits for real database time to pass a period boundary Stripe acts on. */
      const passed = async (at: string) => {
        for (;;) {
          const [row] = await sql`select clock_timestamp() as now`;
          const now = (row!.now as Date).getTime();
          if (now > instantMs(at) + 250) return;
          await Bun.sleep(Math.min(1_000, instantMs(at) + 300 - now));
        }
      };

      // The billing loops, woken by NOTIFY exactly as in a web process;
      // started inside the guarded block, so teardown runs whichever fails.
      let listening: { readonly unlisten: () => Promise<void> } | null = null;
      let leasing = true;
      let lease: Promise<void> = Promise.resolve();
      /** Every loop started so far, kept as it starts, so teardown stops each. */
      const loopsStarted: { readonly stop: () => Promise<unknown> }[] = [];
      const keep = (loop: { readonly stop: () => Promise<unknown> } | null) => {
        if (loop) loopsStarted.push(loop);
      };
      let startCleanup = () => {};
      try {
        const wakes = createWorkWakes();
        listening = await app.database.listenWorkWakes({
          onNotify: wakes.wake,
          onListen: wakes.wakeAll,
        });
        await app.database.renewServiceInstance({ instanceId, role: 'web' });
        lease = (async () => {
          while (leasing) {
            await app.database.renewServiceInstance({
              instanceId,
              role: 'web',
            });
            await Bun.sleep(500);
          }
        })();
        // The billing loops as work.ts composes them, except that a cleanup
        // delivery that must try again (a payment still settling) is due
        // again in 2 s, not after the privacy jobs' 60 s doubling back-off,
        // which cleanup-worker.test.ts covers.
        const wake = wakes.of('billing');
        const loops = {
          app,
          instanceId,
          waits: hostWaits,
          fetch: world.fetch,
          wake,
        };
        keep(startBillingSubscriptions(loops));
        keep(startBillingRefunds(loops));
        keep(startBillingPurchases(loops));
        // The cleanup loop starts at closure (step 11), so the payment it
        // must refund has settled before its first pass reads the invoices.
        startCleanup = () =>
          keep(
            startBillingCleanup({
              ...loops,
              retryAt: (now) => addMs(now, 2_000),
            }),
          );
        await sql`insert into users(id,username,email,email_verified) values(${member.userId},${member.userId},${`${member.userId}@journey.invalid`},true)`;
        await sql`insert into actors(id,user_id,kind) values(${member.actorId},${member.userId},'human')`;
        await admitParticipants(sql, [member.userId]);
        const [stored] =
          await sql`select state from release_flags where key = 'premium-checkout'`;
        flagBefore = (stored?.state as string | undefined) ?? null;
        await sql`insert into release_flags (key, state, revision) values ('premium-checkout', 'enabled', 1)
        on conflict (key) do update set state = 'enabled', revision = release_flags.revision + 1`;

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
        customer = owner!.customerId;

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
        const [clock] = await sql`select clock_timestamp() as now`;
        const closedAt = (clock!.now as Date).toISOString();
        await eraseAccount(app)(member, closedAt);
        // 11. Stripe's retry collects the open renewal just after the member
        // closed; then the closure's vendor cleanup runs and must refund it.
        await passed(iso(instantMs(closedAt) + 1_000));
        await world.recover(customer);
        startCleanup();
        /** Waits for the closure's vendor cleanup to make a call. */
        const called = async (call: string) => {
          const started = performance.now();
          while (performance.now() - started < CLEANS_UP_WITHIN_MS) {
            if (world.calls().includes(call)) return true;
            await Bun.sleep(250);
          }
          throw Error(
            `closure: no ${call}; Stripe calls: ${world.calls().join(', ')}`,
          );
        };
        await called(`DELETE /v1/subscriptions/${subscription}`);
        // A recorded request is not a done one: wait on the world's own state.
        const done = async (step: string, holds: () => boolean) => {
          const started = performance.now();
          while (performance.now() - started < CLEANS_UP_WITHIN_MS) {
            if (holds()) return;
            await Bun.sleep(250);
          }
          throw Error(
            `closure: ${step} not done; Stripe calls: ${world.calls().join(', ')}`,
          );
        };
        await done('refund', () => world.refundsOf(customer!).length > 0);
        await done('customer deletion', () => world.customerDeleted(customer!));
        await world.settled();
        const calls = world.calls();
        assert({
          given:
            'the paying member closing their account, and a Stripe retry collecting the open renewal just after',
          should:
            'cancel the subscription, refund the payment that came after closure in full, then delete the Stripe customer',
          actual: [
            calls.includes(`DELETE /v1/subscriptions/${subscription}`),
            calls.indexOf('POST /v1/refunds') <
              calls.indexOf(`DELETE /v1/customers/${customer}`),
            world.refundsOf(customer).map(({ amount }) => amount),
            world.customerDeleted(customer),
          ],
          expected: [true, true, [1000], true],
        });
      } finally {
        // Every step runs, whichever fails; a failure is raised after the
        // block, so it never masks the journey's own.
        const step = async (work: () => Promise<unknown>) => {
          try {
            await work();
          } catch (error) {
            teardownFailures.push(error);
          }
        };
        // Loops and listener first: a stalled lease renewal never holds them.
        for (const loop of loopsStarted) await step(() => loop.stop());
        await step(async () => listening?.unlisten());
        leasing = false;
        await step(() => lease);
        // Only a flag the journey opened is put back; never read, never touched.
        if (flagBefore !== undefined)
          await step(() =>
            flagBefore === null
              ? sql`delete from release_flags where key = 'premium-checkout'`
              : sql`update release_flags set state = ${flagBefore}, revision = revision + 1 where key = 'premium-checkout'`,
          );
        await step(
          () =>
            sql`delete from service_instances where instance_id=${instanceId}`,
        );
        // Everything the journey wrote, by the member and every Stripe
        // customer they had (read back, so a run that failed early is covered).
        const user = member.userId;
        // Every customer the world made, mapped or not (a receipt can be
        // stored before its customer is mapped), plus any mapping read back.
        const known: string[] = [];
        await step(async () => {
          const rows =
            (await sql`select vendor_customer_id from billing_customers where user_id=${user}`) as {
              vendor_customer_id: string;
            }[];
          known.push(...rows.map((row) => row.vendor_customer_id));
        });
        const vendors = [
          ...new Set([
            ...world.customerIds(),
            ...(customer ? [customer] : []),
            ...known,
          ]),
        ];
        const ids = sql.array(vendors, 'text');
        for (const statement of [
          () =>
            sql`delete from billing_payment_observations where user_id=${user} or vendor_customer_id = any(${ids}::text[])`,
          () =>
            sql`delete from billing_refund_actions where user_id=${user} or vendor_customer_id = any(${ids}::text[])`,
          () =>
            sql`delete from billing_webhook_events where vendor_customer_id = any(${ids}::text[])`,
          () =>
            sql`delete from account_entitlement_grants where user_id=${user}`,
          () => sql`delete from billing_purchases where user_id=${user}`,
          () => sql`delete from billing_subscriptions where user_id=${user}`,
          () =>
            sql`delete from billing_customers where user_id=${user} or vendor_customer_id = any(${ids}::text[])`,
          () =>
            sql`delete from necessary_evidence_erasure_requests where user_id=${user}`,
          () => sql`delete from account_age where user_id=${user}`,
          () => sql`delete from account_terms where user_id=${user}`,
          () => removeAccount({ userId: user }),
        ])
          await step(statement);
      }
      if (teardownFailures.length > 0) throw teardownFailures[0];
      const after = await rowCounts(sql);
      assert({
        given: 'the journey cleaned up after itself',
        should: 'leave no table with more rows than it began with',
        actual: [...after]
          .filter(([table, n]) => n > (before.get(table) ?? 0))
          .map(([table, n]) => `${table}: ${before.get(table) ?? 0} -> ${n}`),
        expected: [],
      });
    }),
  // Five period boundaries in real database time, each settled through the
  // woken billing loops: well past the suite default (createTestApp's 30 s).
  JOURNEY_TIMEOUT_MS,
);
