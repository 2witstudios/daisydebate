import {
  expect,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';

/**
 * The debater room's one voice for the Round moving (`RoundAnnouncer`,
 * LAUNCH-12.2): what a screen reader was last told about the floor.
 */
export const spoken = (page: Page): Locator => page.locator('#round-announcer');

type Listening = Window & { __roundSaid?: string[] };

/**
 * Records every sentence the room's voice says, in order, from the moment
 * the document starts. The region holds only its latest sentence, and a
 * second change a moment later replaces the first, so a reader hears both
 * while the region alone shows one.
 */
function recordRoundVoice() {
  const listening = window as Listening;
  if (listening.__roundSaid) return;
  const said: string[] = [];
  listening.__roundSaid = said;
  new MutationObserver((records) => {
    const voice = records
      .map((record) =>
        record.target instanceof Element
          ? record.target.closest('#round-announcer')
          : record.target.parentElement?.closest('#round-announcer'),
      )
      .find((host) => host != null);
    const sentence = voice?.textContent ?? '';
    if (voice && sentence !== '') said.push(sentence);
  }).observe(document, { subtree: true, childList: true, characterData: true });
}

/**
 * Listens to the room's voice on every page the target opens or reloads,
 * and on a page already open.
 */
export async function listenToRoomVoice(
  target: Page | BrowserContext,
): Promise<void> {
  await target.addInitScript(recordRoundVoice);
  if ('evaluate' in target) await target.evaluate(recordRoundVoice);
}

const heard = (page: Page) =>
  page.evaluate(() => [...((window as Listening).__roundSaid ?? [])]);

/** The room's voice has said a sentence containing `words` since listening began. */
export const expectSaid = (page: Page, words: string | RegExp) =>
  expect
    .poll(() => heard(page), { timeout: 20_000 })
    .toContainEqual(
      typeof words === 'string'
        ? expect.stringContaining(words)
        : expect.stringMatching(words),
    );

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
