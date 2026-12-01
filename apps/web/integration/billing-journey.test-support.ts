import { hostWaits } from '@daisy/worker/host';
import { assert } from 'riteway/bun';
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

/**
 * A member's billing journey against the Stripe test world (LAUNCH-4.3): the
 * real billing routes, the real billing loops woken by the billing work kind,
 * real webhook verification and PostgreSQL. Only the member boundary is
 * injected (the route's sign-in gate is proven elsewhere); release authority,
 * purchase admission and every vendor read are the production ones. The
 * world's periods last `PERIOD_MS`, so each period boundary is reached in real
 * database time.
 */

/** A settled state must appear within this, with the loops woken by receipts. */
export const SETTLES_WITHIN_MS = 15_000;
/**
 * A period holds the most settles any one period carries (failed renewal,
 * recovery and cancel; or the draft hour, its grace and the renewal), with
 * room for delivery: a slow pass cannot cross the next boundary.
 */
export const PERIOD_MS = 4 * SETTLES_WITHIN_MS;
/**
 * The bound on closure's vendor cleanup in a journey: subscription cancelled,
 * a late payment refunded and the Stripe customer deleted. A delivery that
 * must try again is due again in 2 s here (the production back-off is
 * cleanup-worker.test.ts's), so a cleanup that makes progress finishes well
 * inside it; one that cannot is what ISSUE-1584 was.
 */
const CLEANS_UP_WITHIN_MS = 240_000;
export const iso = (ms: number) => new Date(ms).toISOString();

type Sql = Parameters<Parameters<typeof withSql>[0]>[0];
export type World = ReturnType<typeof createStripeTestWorld>;
type Routes = ReturnType<typeof composeBillingRoutes>;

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

export type BillingJourney = {
  readonly sql: Sql;
  /** The journey's member, signed in on every route. */
  readonly member: { readonly userId: string; readonly actorId: string };
  readonly world: World;
  readonly routes: Routes;
  /** A form POST from the billing page, as the member's browser sends it. */
  readonly form: (path: string) => Request;
  /** Reads the member's state until `wanted`, or fails naming the last state and the vendor calls. */
  readonly settled: (
    step: string,
    wanted: (view: BillingSettings) => boolean,
  ) => Promise<{ readonly view: BillingSettings; readonly ms: number }>;
  /** Waits for real database time to pass a period boundary Stripe acts on. */
  readonly passed: (at: string) => Promise<void>;
  /** Closes the member's account at the database's now, returning that instant. */
  readonly close: () => Promise<string>;
  /**
   * Starts closure's vendor cleanup loop, as a web process runs it, and
   * returns the deadline (`performance.now()`) by which the whole cleanup
   * must finish: one bound for every wait that follows.
   */
  readonly startCleanup: () => number;
};

/**
 * Runs `work` as one member's journey and always tears it down: the loops and
 * listener first, then every row the journey wrote, by the member and every
 * Stripe customer the world made. It then asserts no table grew.
 */
export function withBillingJourney(
  work: (journey: BillingJourney) => Promise<void>,
) {
  return withSql(async (sql) => {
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
    const settled: BillingJourney['settled'] = async (step, wanted) => {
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
    const passed = async (at: string) => {
      for (;;) {
        const [row] = await sql`select clock_timestamp() as now`;
        const now = (row!.now as Date).getTime();
        if (now > instantMs(at) + 250) return;
        await Bun.sleep(Math.min(1_000, instantMs(at) + 300 - now));
      }
    };
    const close = async () => {
      const [clock] = await sql`select clock_timestamp() as now`;
      const closedAt = (clock!.now as Date).toISOString();
      await eraseAccount(app)(member, closedAt);
      return closedAt;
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
          await app.database.renewServiceInstance({ instanceId, role: 'web' });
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
      // The cleanup loop starts when the journey says, so each closure
      // ordering is reached on purpose, never by a race.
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
      await work({
        sql,
        member,
        world,
        routes,
        form,
        settled,
        passed,
        close,
        startCleanup: () => {
          startCleanup();
          return performance.now() + CLEANS_UP_WITHIN_MS;
        },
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
      const vendors = [...new Set([...world.customerIds(), ...known])];
      const ids = sql.array(vendors, 'text');
      for (const statement of [
        () =>
          sql`delete from billing_payment_observations where user_id=${user} or vendor_customer_id = any(${ids}::text[])`,
        () =>
          sql`delete from billing_refund_actions where user_id=${user} or vendor_customer_id = any(${ids}::text[])`,
        () =>
          sql`delete from billing_webhook_events where vendor_customer_id = any(${ids}::text[])`,
        () => sql`delete from account_entitlement_grants where user_id=${user}`,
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
  });
}

/**
 * Waits until `holds`, or fails at the cleanup's one `deadline` (from
 * `startCleanup`) naming the step and every Stripe call made. Every wait in
 * a closure shares that deadline, so the whole cleanup is held to
 * `CLEANS_UP_WITHIN_MS`, not each step to its own.
 */
export async function byCleanupDeadline<T>(
  world: World,
  deadline: number,
  step: string,
  holds: () => T | null | false,
): Promise<T> {
  while (performance.now() < deadline) {
    const held = holds();
    if (held !== null && held !== false) return held;
    await Bun.sleep(250);
  }
  throw Error(
    `closure: ${step} not done within ${CLEANS_UP_WITHIN_MS} ms of the cleanup starting; Stripe calls: ${world.calls().join(', ')}`,
  );
}

/**
 * Waits for closure's vendor cleanup to finish with the Stripe customer
 * deleted by the cleanup's deadline. A recorded request is not a done one:
 * it waits on the world's own state.
 */
export async function cleanedUp(
  world: World,
  customer: string,
  deadline: number,
) {
  await byCleanupDeadline(
    world,
    deadline,
    'refund',
    () => world.refundsOf(customer).length > 0,
  );
  await byCleanupDeadline(world, deadline, 'customer deletion', () =>
    world.customerDeleted(customer),
  );
  await world.settled();
}

/**
 * What a finished closure cleanup leaves at Stripe: the subscription
 * cancelled, the payment taken after closure refunded once and in full, and
 * the customer deleted only after that refund.
 */
export function closureCleanupAtStripe(
  world: World,
  customer: string,
  subscription: string | null,
) {
  const calls = world.calls();
  return [
    calls.includes(`DELETE /v1/subscriptions/${subscription}`),
    world.refundsOf(customer).map(({ amount }) => amount),
    calls.indexOf('POST /v1/refunds') <
      calls.indexOf(`DELETE /v1/customers/${customer}`),
    world.customerDeleted(customer),
  ];
}
export const cleanedUpAtStripe = [true, [1000], true, true];
