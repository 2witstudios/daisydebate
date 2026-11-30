import { createId } from '@paralleldrive/cuid2';
import { isNamedSeat } from '@daisy/protocol/round-view';
import { sameSeat } from '@daisy/protocol/seats';
import type { Page } from '@playwright/test';
import { expect, test } from './support/fixtures';
import { resetRateLimits, signUpMember } from './support/accounts';
import { assertNoSeriousFindings } from './support/axe';
import {
  closeRoom,
  createFromPlay,
  reread,
  rosterSeatName,
  seatFromLabel,
} from './support/room-launch-flow';
import { pressByKeyboard } from './support/round-voice';

/**
 * The launch loop for a member who uses a keyboard, a screen reader, 200
 * percent zoom or reduced motion (LAUNCH-12). The live Round, its result
 * and analysis, billing and a conversation are scanned inside the journeys
 * that reach them (round-commands, round-journeys, round-analysis,
 * billing-native, billing-locked, dm-consent); this file holds the screens a
 * member reaches without a Round: the Lobby, a Room and its seat, Pricing,
 * billing and Messages. Chromium only: the auth journeys carry the engine
 * matrix.
 */
test.beforeEach(async ({ request }) => {
  await resetRateLimits(request);
});

/** Playwright has no browser zoom: half the width is twice the CSS pixels per inch. */
const ZOOMED = { width: 640, height: 800 } as const;

const scrollsSideways = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth + 1,
  );

/** Every animation or transition still moving after the page settled. */
const moving = (page: Page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((animation) => {
        const duration = Number(animation.effect?.getComputedTiming().duration);
        return (
          animation.playState === 'running' &&
          Number.isFinite(duration) &&
          duration > 1
        );
      })
      .map((animation) =>
        animation instanceof CSSAnimation
          ? animation.animationName
          : animation instanceof CSSTransition
            ? animation.transitionProperty
            : 'script animation',
      ),
  );

test('the Lobby, a Room and its seat taken from the keyboard pass axe, and fit 200 percent zoom (LAUNCH-12.1, LAUNCH-12.6, LAUNCH-12.7)', async ({
  page,
}) => {
  test.slow();
  await signUpMember(page.request);
  let roomId: string | undefined;
  try {
    const created = await createFromPlay(
      page,
      `Loop ${createId().slice(0, 8)}`,
    );
    roomId = created.id;

    await page.goto('/lobby');
    await expect(
      page
        .getByRole('region', { name: 'Available rooms' })
        .getByRole('listitem')
        .filter({ hasText: created.title }),
    ).toHaveCount(1);
    await assertNoSeriousFindings(page);

    await page.goto(`/rooms/${created.id}`);
    // #919 saw two unnamed banners in the Room's server HTML: a header
    // inside main is no landmark, so the page exposes at most the shell's.
    expect(await page.getByRole('banner').count()).toBeLessThanOrEqual(1);
    await assertNoSeriousFindings(page);
    const seat = page.getByRole('button', {
      name: `Take ${rosterSeatName(created, 'Affirmative 1')}`,
      exact: true,
    });
    await pressByKeyboard(seat);
    // The press took exactly the seat it names, for this member.
    const pressed = seatFromLabel(created, 'Affirmative 1');
    await expect(async () => {
      const view = await reread(page.request, created.id);
      expect(
        view.participants
          .filter(isNamedSeat)
          .some(
            (participant) =>
              participant.kind === 'human' &&
              sameSeat(participant.seat, pressed),
          ),
      ).toBe(true);
    }).toPass({ timeout: 10_000 });
    await assertNoSeriousFindings(page);

    await page.setViewportSize(ZOOMED);
    for (const path of ['/lobby', `/rooms/${created.id}`]) {
      await page.goto(path);
      await page.evaluate(() => document.fonts.ready);
      expect(await scrollsSideways(page), path).toBe(false);
    }
  } finally {
    if (roomId) await closeRoom(page.request, roomId);
  }
});

const roundlessScreens = [
  '/',
  '/lobby',
  '/pricing',
  '/settings/billing',
  '/messages',
] as const;

test('the loop’s screens without a Round fit 200 percent zoom (LAUNCH-12.6)', async ({
  page,
}) => {
  await signUpMember(page.request);
  await page.setViewportSize(ZOOMED);
  for (const path of roundlessScreens) {
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    expect(await scrollsSideways(page), path).toBe(false);
  }
});

test('the loop’s screens without a Round stay still with reduced motion (LAUNCH-12.6)', async ({
  page,
}) => {
  await signUpMember(page.request);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const path of roundlessScreens) {
    await page.goto(path);
    // Hovering what moves on hover (Home's notes peel and play their icon)
    // must not move it either.
    const first = page.getByRole('main').getByRole('link').first();
    if ((await first.count()) > 0) await first.hover();
    expect(await moving(page), path).toEqual([]);
  }
});

test('Messages has no serious or critical findings (LAUNCH-12.1)', async ({
  page,
}) => {
  await signUpMember(page.request);
  await page.goto('/messages');
  await expect(page.getByRole('main')).toBeVisible();
  await assertNoSeriousFindings(page);
});

test('a member’s home has exactly one h1 on a desktop and a phone (#919)', async ({
  page,
}) => {
  await signUpMember(page.request);
  for (const size of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  }
});

test('a newcomer’s Home and profiles pass axe and fit 200 percent zoom and a phone (LAUNCH-14.8)', async ({
  page,
  browser,
}) => {
  const other = await browser.newContext();
  try {
    const { username: stranger } = await signUpMember(other.request);
    const { username } = await signUpMember(page.request);
    const screens = ['/', `/profile/${username}`, `/profile/${stranger}`];
    for (const path of screens) {
      await page.goto(path);
      await expect(page.getByRole('main')).toBeVisible();
      await assertNoSeriousFindings(page);
    }
    for (const size of [ZOOMED, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      for (const path of screens) {
        await page.goto(path);
        await page.evaluate(() => document.fonts.ready);
        expect(await scrollsSideways(page), `${path} at ${size.width}`).toBe(
          false,
        );
      }
    }
  } finally {
    await other.close();
  }
});
