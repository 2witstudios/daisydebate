import type { Page, Request } from '@playwright/test';
import { expect } from './fixtures';
import { resolveE2EPorts } from '../../playwright.config';

/**
 * A buyer's steps on Stripe's own pages in the billing browser run
 * (playwright.billing.config.ts): reaching the hosted page, and the step
 * taken there in the Stripe test world (stripe-world-control.ts).
 */
const stripeWorldControl = `http://127.0.0.1:${resolveE2EPorts(process.env).stripe}`;

/**
 * Submits the buyer's form for real and hands its answer to the browser while
 * offline, so the hosted page is asked for and never reached. `form` is the
 * path the form posts to: a route whose 303 the browser follows, or a page
 * whose server action answers a hydrated page with the destination, which
 * the page then loads as a document. The browser goes offline before the
 * submit (a routed request is still answered, and `route.fetch` sends the
 * buyer's real POST from outside the browser), as the removed #930 proof
 * did. Resolves with the hosted request, whose URL the server sent the buyer to.
 */
export async function followToHostedPage(
  page: Page,
  form: string,
  submit: () => Promise<void>,
  hostedOrigin: string,
): Promise<Request> {
  await page.route(`**${form}`, async (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ response: await route.fetch({ maxRedirects: 0 }) })
      : route.fallback(),
  );
  const hosted = page.waitForRequest((request) =>
    request.url().startsWith(hostedOrigin),
  );
  // A submit that throws first leaves the waiter to time out on its own: its
  // rejection is handled here, and the submit's own error is what fails.
  hosted.catch(() => undefined);
  await page.context().setOffline(true);
  try {
    await submit();
    return await hosted;
  } finally {
    await page.context().setOffline(false);
    await page.unroute(`**${form}`);
  }
}

/** The buyer's step on Stripe's page, taken in the test world; Stripe's way back. */
export async function takeHostedStep(
  page: Page,
  step: '/checkout/pay' | '/portal/cancel',
  url: string,
): Promise<string> {
  const answer = await page.request.post(`${stripeWorldControl}${step}`, {
    data: { url },
  });
  expect(answer.status()).toBe(200);
  return ((await answer.json()) as { returnUrl: string }).returnUrl;
}

/** Every Stripe API call the server made, as "METHOD /v1/path". */
export async function stripeWorldCalls(page: Page): Promise<string[]> {
  return (await (
    await page.request.get(`${stripeWorldControl}/calls`)
  ).json()) as string[];
}
