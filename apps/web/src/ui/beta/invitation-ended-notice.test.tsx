import { mountBrowserClient } from '../test-support/browser-client.test-support';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import type * as Client from './invitation-ended-notice.test-support';

setupRitewayBun();

test('the ended invitation’s notice takes lost focus on arrival, never focus the member has placed (ISSUE-1585)', async () => {
  const mount = () =>
    mountBrowserClient<typeof Client>(
      Bun.resolveSync(
        './invitation-ended-notice.test-support',
        import.meta.dir,
      ),
    );
  const lost = await mount();
  const placed = await mount();
  const field = placed.browser.document.createElement('input');
  placed.browser.document.body.append(field);
  field.focus();
  try {
    for (const fixture of [lost, placed])
      await fixture.act(async () =>
        fixture.root.render(
          fixture.createElement(fixture.InvitationEndedNotice),
        ),
      );
    assert({
      given:
        'the notice arriving with focus on the page, and arriving with focus in a field',
      should: 'focus the notice, and leave the field focused',
      actual: [
        lost.browser.document.activeElement?.getAttribute('role'),
        placed.browser.document.activeElement === field,
      ],
      expected: ['status', true],
    });
  } finally {
    for (const fixture of [lost, placed]) {
      await fixture.act(async () => fixture.root.unmount());
      await fixture.browser.happyDOM.abort();
    }
  }
});
