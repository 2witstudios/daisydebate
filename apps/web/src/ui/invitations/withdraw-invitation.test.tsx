import { mountBrowserClient } from '../test-support/browser-client.test-support';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import type * as Client from './withdraw-invitation.test-support';

setupRitewayBun();

test('a refused Withdraw hands focus back to its row’s button once it was lost (ISSUE-1593)', async () => {
  const {
    act,
    createElement,
    root,
    WithdrawInvitation,
    WithAppRouter,
    refusedWith,
    container,
    browser,
  } = await mountBrowserClient<typeof Client>(
    Bun.resolveSync('./withdraw-invitation.test-support', import.meta.dir),
    (browser) => ({
      URL,
      URLSearchParams,
      performance: { now: () => 0 },
      crypto: { getRandomValues: (values: Uint32Array) => values.fill(0) },
      process: { env: { NODE_ENV: 'test' } },
      Element: browser.Element,
      HTMLElement: browser.HTMLElement,
      self: browser,
      FormData: browser.FormData,
      location: browser.location,
      navigator: browser.navigator,
    }),
  );
  let answer!: () => void;
  const action = () =>
    new Promise<ReturnType<typeof refusedWith>>((resolve) => {
      answer = () => resolve(refusedWith({}, 'That invitation already ended.'));
    });
  try {
    await act(async () =>
      root.render(
        createElement(WithAppRouter, {
          children: createElement(WithdrawInvitation, {
            invitationId: 'i'.repeat(24),
            action,
          }),
        }),
      ),
    );
    const button = container.querySelector('button')!;
    button.focus();
    await act(async () => {
      button.click();
    });
    // The pending button is disabled, and focus falls to the page.
    await act(async () => {
      const elsewhere = browser.document.createElement('input');
      browser.document.body.appendChild(elsewhere);
      elsewhere.focus();
      elsewhere.remove();
    });
    await act(async () => answer());
    assert({
      given: 'a Withdraw whose disabled button lost focus, then a refusal',
      should: 'say the refusal and return focus to that row’s Withdraw',
      actual: [
        container.textContent?.includes('That invitation already ended.'),
        browser.document.activeElement?.id,
      ],
      expected: [true, `withdraw-invitation-${'i'.repeat(24)}`],
    });
  } finally {
    await act(async () => root.unmount());
    await browser.happyDOM.abort();
  }
});
