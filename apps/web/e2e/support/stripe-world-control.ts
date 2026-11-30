import { systemClock } from '@daisy/clock';
import { createId } from '@paralleldrive/cuid2';
import {
  createStripeTestWorld,
  type StripeTestWorld,
} from '../../src/features/billing/stripe-test-world.test-support';

/**
 * The billing browser run's Stripe (LAUNCH-4.8, LAUNCH-19.8): the production
 * server's vendor transport is a Stripe test world, and the buyer's hosted steps,
 * which happen on Stripe's own pages, are taken here on the loopback control
 * port. A browser cannot be routed onto a redirect, so a spec watches the
 * 303 to the hosted page being asked for, then asks this port to take the
 * step a member takes there and follows Stripe's way back to Daisy:
 *   POST /checkout/pay    {url}  the hosted Checkout is paid, Premium or a
 *                               club's seats as the session sells; → {returnUrl}
 *   POST /portal/cancel   {url}  Premium is cancelled in the Portal; → {returnUrl}
 *   GET  /calls                  every Stripe API call the server made
 * Signed events go to the server's own webhook route. Test-only: nothing
 * under src/ imports it.
 */
export function startStripeWorldControl(input: {
  readonly port: number;
  /** The web server's own listener, which receives the signed events. */
  readonly appPort: number;
}) {
  const webhook = `http://127.0.0.1:${input.appPort}/api/webhooks/stripe`;
  const world: StripeTestWorld = createStripeTestWorld({
    clock: systemClock,
    ids: createId,
    deliver: async (request) =>
      globalThis.fetch(webhook, {
        method: 'POST',
        headers: request.headers,
        body: await request.text(),
      }),
    downstream: globalThis.fetch,
  });
  const urlOf = async (request: Request) => {
    const body = (await request.json()) as { url?: unknown };
    return typeof body.url === 'string' ? body.url : '';
  };
  Bun.serve({
    hostname: '127.0.0.1',
    port: input.port,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method === 'GET' && path === '/calls')
        return Response.json(world.calls());
      if (request.method !== 'POST') return new Response(null, { status: 404 });
      if (path === '/checkout/pay') {
        const open = world.openCheckout(await urlOf(request));
        if (!open) return new Response(null, { status: 404 });
        await world.pay(open.sessionId);
        return Response.json({ returnUrl: open.successUrl });
      }
      if (path === '/portal/cancel') {
        const portal = world.portalCustomer(await urlOf(request));
        if (!portal) return new Response(null, { status: 404 });
        await world.cancelAtPeriodEnd(portal.customerId);
        return Response.json({ returnUrl: portal.returnUrl });
      }
      return new Response(null, { status: 404 });
    },
  });
  return world;
}
