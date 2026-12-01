import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, openPage, test } from './support/fixtures';
import type { Page } from '@playwright/test';
import { signUpWaitlisted } from './support/accounts';
import { resolveE2EPorts } from '../playwright.config';
import { hydrated } from './support/hydration';
import {
  followToHostedPage,
  stripeWorldCalls,
  takeHostedStep,
} from './support/stripe-hosted';

/**
 * LAUNCH-19.8: a new organizer's whole Club purchase in a real browser, in
 * the billing run's launch configuration (playwright.billing.config.ts):
 * an organizer still waiting at the invite gate starts a club, pays for its
 * seats in the Stripe test world, sees the billing page confirm the paid plan
 * by itself, lets themselves in with Enter Daisy (ADR 0974), then sends a seat
 * invitation. Nothing in the organizer's half is written by SQL or done by an
 * operator: the club, its purchase, its paid plan and the admission come from
 * the organizer's own steps and Stripe's signed events.
 *
 * Start a club posts through a server action. A hydrated page gets the
 * hosted Checkout URL back as action state and loads it as a document; a page
 * posted before hydration gets a 303 to it. Either way the action's answer is
 * handed to the browser offline and the hosted page being asked for is the
 * proof (stripe-hosted.ts); the pay step is taken on the world's control port.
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

const mailBase = `http://127.0.0.1:${resolveE2EPorts(process.env).mail}`;

/** The path of the newest seat invitation mailed to this address. */
async function invitationLink(page: Page, email: string): Promise<string> {
  let link: string | undefined;
  await expect(async () => {
    const response = await page.request.get(`${mailBase}/mails?to=${email}`);
    const mails = (await response.json()) as { text: string }[];
    link = mails
      .map(
        (mail) =>
          mail.text.match(/https:\/\/\S+\/clubs\/invitations\/\S+/)?.[0],
      )
      .filter(Boolean)
      .at(-1);
    expect(link).toBeTruthy();
  }).toPass({ timeout: 20_000 });
  return new URL(link!).pathname;
}

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  await setFlag('club-seats', 'enabled');
});
test.afterAll(async () => {
  await setFlag('club-seats', 'default');
});

test('a new organizer waiting at the invite gate starts a club, pays for three seats in hosted Checkout, sees the plan confirmed, lets themselves in, and a waiting student accepts a seat and is let in by it (ADR 0974, ADR 0977)', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  // No operator step: the organizer is still on the beta list (LAUNCH-19.7).
  await signUpWaitlisted(page.request);

  // Start a club: its name, kind and seats, priced before anything is paid.
  const start = await page.goto('/clubs/new');
  expect(start?.headers()['content-security-policy']).toContain(
    'https://checkout.stripe.com',
  );
  const submit = page.getByRole('button', {
    name: 'Continue to checkout',
    exact: true,
  });
  await hydrated(submit);
  await page.getByLabel('Club name').fill('Riverside Debate');
  await page.getByRole('radio', { name: /^School\b/ }).check();
  const more = page.getByRole('button', { name: 'One seat more' });
  await more.click();
  await more.click();
  await expect(page.getByLabel('Seats', { exact: true })).toHaveValue('3');
  const offer = page.getByRole('complementary', { name: 'Club plan' });
  await expect(offer.getByText('$30', { exact: true })).toBeVisible();
  await expect(offer.getByText('3 seats × $10')).toBeVisible();

  const checkout = await followToHostedPage(
    page,
    '/clubs/new',
    () => submit.click(),
    'https://checkout.stripe.com/',
  );
  expect(checkout.url()).toMatch(
    /^https:\/\/checkout\.stripe\.com\/[a-z]\/pay\/cs_test_[A-Za-z0-9_]+$/,
  );

  // Paid on the hosted page; Stripe returns the organizer to the club's billing.
  const returnUrl = await takeHostedStep(page, '/checkout/pay', checkout.url());
  const back = new URL(returnUrl);
  expect(back.pathname).toMatch(/^\/clubs\/[a-z0-9]{24}\/billing$/);
  expect(back.searchParams.get('purchase')).toMatch(/^[a-z0-9]{24}$/);
  const club = back.pathname.split('/')[2]!;
  await page.goto(returnUrl);

  // The return page re-reads itself until the paid plan shows (LAUNCH-19.4).
  const plan = page.getByText('$30', { exact: true });
  await expect(plan).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('3 × $10', { exact: true })).toBeVisible();
  await expect(page.getByText(/Your purchase is being checked/)).toHaveCount(0);
  await expect(
    page.getByRole('row').filter({ hasText: 'Seats, monthly' }),
  ).toContainText('$30.00');
  const billing = await (
    await page.request.get(`/api/clubs/${club}/billing`)
  ).json();
  expect(billing).toMatchObject({
    club: { name: 'Riverside Debate' },
    plan: {
      state: 'active',
      seatCount: 3,
      seatPriceMinor: 1000,
      monthlyTotalMinor: 3000,
    },
  });

  // Still waiting: the paid club offers its manager a way in, and nothing
  // only a member can change yet.
  await expect(page.getByText('Change seats')).toHaveCount(0);
  await page.getByRole('button', { name: 'Enter Daisy', exact: true }).click();
  // Admitted under club:<id>, the manager lands on the paid seats.
  await expect(page).toHaveURL(new RegExp(`/clubs/${club}/seats$`));
  await expect(
    page.getByRole('heading', { name: 'Seats', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enter Daisy' })).toHaveCount(
    0,
  );

  // The paid seats: invite a student who is still on the beta list too.
  const studentContext = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const student = await openPage(studentContext, 'seat invitee');
    const studentAccount = await signUpWaitlisted(student.request);
    await page.getByLabel('Email').fill(studentAccount.email);
    await page.getByRole('button', { name: 'Send invitation' }).click();
    await expect(page.getByRole('status')).toContainText('Invitation sent');
    await expect(page.getByText(studentAccount.email)).toBeVisible();

    // The student opens the emailed link while waiting, accepts the paid
    // seat, and is let in by it (LAUNCH-19.9): no operator step either.
    await student.goto(await invitationLink(student, studentAccount.email));
    await expect(student.getByText('Riverside Debate').first()).toBeVisible();
    await student.getByRole('button', { name: 'Accept the seat' }).click();
    await expect(async () => {
      await student.goto('/lobby');
      await expect(student).not.toHaveURL(/\/beta/, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
  } finally {
    await studentContext.close();
  }

  // Every vendor call was the server's, through the real SDK.
  expect(await stripeWorldCalls(page)).toContain('POST /v1/checkout/sessions');
});
