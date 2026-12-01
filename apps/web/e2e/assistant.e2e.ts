import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { origin, signUpMember } from './support/accounts';
import { watchCspViolations } from './support/csp';
import { expect, test } from './support/fixtures';

/**
 * The Assistant in Prep, end to end in a browser: the real panel, driver,
 * streamed route, turn runner, tools, document store and editor, with only
 * the model answered locally. A member asks for a case and it appears in
 * their drive; they open it and ask for a change, which waits as a proposal
 * until they apply it; what they applied is saved, and the conversation is
 * still there after a reload. The spec opens `prep-assistant` and closes it
 * again; the suite runs one worker, so no other spec sees it open.
 */
const run = (script: string, ...args: string[]) =>
  promisify(execFile)(
    'bun',
    [fileURLToPath(new URL(`./support/${script}`, import.meta.url)), ...args],
    { timeout: 20000, maxBuffer: 4096 },
  );
const setFlag = (state: 'enabled' | 'default') =>
  run('release-flag-process.ts', 'prep-assistant', state);

const assistant = (page: Page) =>
  page.getByRole('complementary', { name: 'Assistant' });
const ask = async (page: Page, text: string) => {
  const field = assistant(page).getByRole('textbox', {
    name: 'Ask the Assistant',
  });
  await expect(field).toBeEnabled();
  await field.fill(text);
  await field.press('Enter');
};

test.describe.configure({ mode: 'serial' });
test.afterAll(async () => {
  await setFlag('default');
});

test('Prep has no Assistant while its release flag is closed', async ({
  page,
  context,
}) => {
  await setFlag('default');
  await signUpMember(context.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/prep');
  await expect(page.getByRole('navigation', { name: 'Files' })).toBeVisible();
  await expect(assistant(page)).toHaveCount(0);
  const refused = await context.request.post('/api/assistant/turns', {
    headers: { origin },
    data: {
      v: 1,
      place: { kind: 'prep' },
      input: { kind: 'message', text: 'Hi', openDocumentIds: [] },
    },
  });
  expect(refused.status()).toBe(404);
});

test('a member drafts a case with the Assistant, applies its edit, and finds both saved', async ({
  page,
  context,
}) => {
  await setFlag('enabled');
  await signUpMember(context.request);
  const csp = await watchCspViolations(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/prep');
  const panel = assistant(page);
  const files = page.getByRole('navigation', { name: 'Files' });
  await expect(panel).toBeVisible();

  // A new document: written and saved by the Assistant, then listed in Files.
  await ask(page, 'Draft a neg case');
  await expect(panel.getByText('Draft a neg case')).toBeVisible();
  await expect(panel.getByText('Created “Neg case”')).toBeVisible();
  await expect(
    panel.getByText('I created Neg case with one contention.'),
  ).toBeVisible();
  const row = files.getByRole('button', { name: 'Neg case', exact: true });
  await expect(row).toBeVisible();

  // An open document: the Assistant's edit waits until the member applies it.
  await row.click();
  const editor = page.getByRole('textbox', { name: 'Neg case', exact: true });
  await expect(editor).toContainText('Contention one: costs rise');
  await ask(page, 'Add a roadmap at the top');
  const waiting = panel.getByRole('list', { name: 'Waiting for you' });
  await expect(waiting.getByText('Edit to Neg case')).toBeVisible();
  await expect(
    waiting.getByText('Roadmap: one contention, then weighing.'),
  ).toBeVisible();
  await expect(editor).not.toContainText('Roadmap');
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/documents/save') && response.ok(),
  );
  await waiting.getByRole('button', { name: 'Apply' }).click();
  await expect(editor).toContainText('Roadmap: one contention, then weighing.');
  await saved;
  await expect(
    panel.getByText('The roadmap is at the top of Neg case.'),
  ).toBeVisible();
  await expect(waiting).toHaveCount(0);

  // After a reload the edit is in the stored document and the conversation is read back.
  await page.reload();
  await expect(
    assistant(page).getByText('The roadmap is at the top of Neg case.'),
  ).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Files' })
    .getByRole('button', { name: 'Neg case', exact: true })
    .click();
  const reopened = page.getByRole('textbox', { name: 'Neg case', exact: true });
  await expect(reopened).toContainText(
    'Roadmap: one contention, then weighing.',
  );
  await expect(reopened).toContainText('Contention one: costs rise');

  // A new conversation forgets what was said, here and on the server.
  await assistant(page)
    .getByRole('button', { name: 'New conversation' })
    .click();
  await expect(assistant(page).getByText('Draft a neg case')).toHaveCount(0);
  await page.reload();
  await expect(assistant(page)).toBeVisible();
  await expect(assistant(page).getByText('Draft a neg case')).toHaveCount(0);

  const violations = await csp.read();
  expect(violations.eventViolations).toEqual([]);
  expect(violations.consoleViolations).toEqual([]);
});

test('a member discards an edit and the document is left alone', async ({
  page,
  context,
}) => {
  await setFlag('enabled');
  await signUpMember(context.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/prep');
  const panel = assistant(page);
  await ask(page, 'Draft a neg case');
  await expect(
    panel.getByText('I created Neg case with one contention.'),
  ).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Files' })
    .getByRole('button', { name: 'Neg case', exact: true })
    .click();
  const editor = page.getByRole('textbox', { name: 'Neg case', exact: true });
  await expect(editor).toContainText('Contention one');
  await ask(page, 'Add a roadmap at the top');
  const waiting = panel.getByRole('list', { name: 'Waiting for you' });
  await waiting.getByRole('button', { name: 'Discard' }).click();
  await expect(panel.getByText('I left the case as it was.')).toBeVisible();
  await expect(editor).not.toContainText('Roadmap');
});
