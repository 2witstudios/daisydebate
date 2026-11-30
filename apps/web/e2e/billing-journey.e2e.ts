import { type Page, type Request } from '@playwright/test';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from './support/fixtures';
import { signUpMember } from './support/accounts';
import { resolveE2EPorts } from '../playwright.config';

/**
 * LAUNCH-4.8: a member's money journey in a real browser, in launch
 * configuration (playwright.billing.config.ts): Stripe configured and
 * answered by a Stripe test world, the beta grant no longer counting as
 * Premium, and pricing-page and premium-checkout opened by this file.
 *
 * A browser cannot be routed onto a redirect, so each hosted step is taken
 * the way the removed #930 proof took it: the member's own form POST reaches
 * the real server, its 303 is handed to the browser offline, and the hosted
 * page being asked for proves the document's CSP let the redirect through
 * (the #930 class). The step a member takes on Stripe's page is then taken on
 * the world's control port, and the browser follows Stripe's way back.
 */
const setFlag = (key: string, state: 'enabled' | 'default') =>
  promisify(execFile)(
    'bun',
    [
      fileURLToPath(
        new URL('./support/release-flag-process.ts', import.meta.url),
      ),
      key,
      state,
    ],
    { timeout: 20000, maxBuffer: 4096 },
  );
const control = `http://127.0.0.1:${resolveE2EPorts(process.env).stripe}`;

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  await setFlag('pricing-page', 'enabled');
  await setFlag('premium-checkout', 'enabled');
});
test.afterAll(async () => {
  await setFlag('premium-checkout', 'default');
  await setFlag('pricing-page', 'default');
});

/**
 * Submits the member's form for real and hands its 303 to the browser while
 * offline, so the hosted page is asked for and never reached. The browser
 * goes offline before the submit (a routed request is still answered, and
 * `route.fetch` sends the member's real POST from outside the browser), as
 * the removed #930 proof did. Resolves with the hosted URL the server sent
 * the member to.
 */
async function followToHostedPage(
  page: Page,
  form: '/api/billing/checkout' | '/api/billing/portal',
  submit: () => Promise<void>,
  hostedOrigin: string,
): Promise<Request> {
  await page.route(`**${form}`, async (route) =>
    route.fulfill({ response: await route.fetch({ maxRedirects: 0 }) }),
  );
  const hosted = page.waitForRequest((request) =>
    request.url().startsWith(hostedOrigin),
  );
  await page.context().setOffline(true);
  try {
    await submit();
    return await hosted;
  } finally {
    await page.context().setOffline(false);
    await page.unroute(`**${form}`);
  }
}

/** The member's step on Stripe's page, taken in the test world; Stripe's way back. */
async function takeHostedStep(
  page: Page,
  step: '/checkout/pay' | '/portal/cancel',
  url: string,
): Promise<string> {
  const answer = await page.request.post(`${control}${step}`, {
    data: { url },
  });
  expect(answer.status()).toBe(200);
  return ((await answer.json()) as { returnUrl: string }).returnUrl;
}

test('a free member buys Premium at $10 through hosted Checkout, sees it settle, and cancels it in the Portal', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signUpMember(page.request);

  // The offer: /premium, the document the browser holds from here on.
  const premium = await page.goto('/premium');
  expect(premium?.headers()['content-security-policy']).toContain(
    'https://checkout.stripe.com',
  );
  await page
    .getByRole('link', { name: 'Get Premium · $10/month', exact: true })
    .click();
  // Billing arrives by client navigation: /premium's form-action governs.
  await expect(
    page.getByRole('heading', { name: 'Free account', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('Launch price, yours for as long as you stay subscribed.'),
  ).toBeVisible();

  const checkout = await followToHostedPage(
    page,
    '/api/billing/checkout',
    () =>
      page
        .getByRole('button', { name: 'Get Premium · $10/month', exact: true })
        .click(),
    'https://checkout.stripe.com/',
  );
  expect(checkout.url()).toMatch(
    /^https:\/\/checkout\.stripe\.com\/[a-z]\/pay\/cs_test_[A-Za-z0-9_]+$/,
  );

  // Paid on the hosted page with 4242; Stripe returns the member to Daisy.
  const returnUrl = await takeHostedStep(page, '/checkout/pay', checkout.url());
  expect(new URL(returnUrl).pathname).toBe('/settings/billing');
  await page.goto(returnUrl);
  // The return page re-reads until current evidence says Premium (LAUNCH-4.4).
  await expect(
    page.getByRole('heading', { name: 'You have Premium', exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    page.getByText(/Payment confirmed\. \$10\/month, renewing/),
  ).toBeVisible();
  const paid = await (await page.request.get('/api/billing/settings')).json();
  expect(paid).toMatchObject({
    plan: 'premium',
    priceMinor: 1000,
    manageAvailable: true,
  });

  // /premium now says the member holds it.
  await page.goto('/premium');
  await expect(page.getByText('You have Premium.')).toBeVisible();
  await page.getByRole('link', { name: 'Manage billing', exact: true }).click();
  // /premium has a 'Daisy Premium' heading too: wait for billing itself.
  await expect(page).toHaveURL(/\/settings\/billing$/);
  await expect(
    page.getByRole('button', { name: 'Manage billing or cancel', exact: true }),
  ).toBeVisible();

  // Cancel in the Portal; Stripe returns the member to billing.
  const portal = await followToHostedPage(
    page,
    '/api/billing/portal',
    () =>
      page
        .getByRole('button', { name: 'Manage billing or cancel', exact: true })
        .click(),
    'https://billing.stripe.com/',
  );
  expect(portal.url()).toMatch(
    /^https:\/\/billing\.stripe\.com\/p\/session\/[A-Za-z0-9_]+$/,
  );
  const back = await takeHostedStep(page, '/portal/cancel', portal.url());
  expect(new URL(back).pathname).toBe('/settings/billing');
  await expect(async () => {
    await page.goto(back);
    await expect(
      page.getByRole('heading', {
        name: 'Daisy Premium · cancelled',
        exact: true,
      }),
    ).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(
    page.getByText(/Renewal is off\. Premium stays on until/),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Keep Premium', exact: true }),
  ).toBeVisible();

  // Every vendor call was the server's, through the real SDK.
  const calls = (await (
    await page.request.get(`${control}/calls`)
  ).json()) as string[];
  expect(calls).toContain('POST /v1/checkout/sessions');
  expect(calls).toContain('POST /v1/billing_portal/sessions');
});
