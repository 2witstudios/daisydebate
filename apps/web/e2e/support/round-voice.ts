import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The debater room's one voice for the Round moving (`RoundAnnouncer`,
 * LAUNCH-12.2): what a screen reader was last told about the floor.
 */
export const spoken = (page: Page): Locator => page.locator('#round-announcer');

/**
 * Presses a control the way a keyboard member does (LAUNCH-12.7): it must
 * take focus, and Enter on it, not a pointer, sends it.
 */
export async function pressByKeyboard(control: Locator): Promise<void> {
  await expect(control).toBeEnabled();
  await control.focus();
  await expect(control).toBeFocused();
  await control.page().keyboard.press('Enter');
}
