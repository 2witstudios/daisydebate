import { assert, setupRitewayBun, test } from 'riteway/bun';
import { renderAccessible } from '../../../test-support/rendered/accessible';
import { DataRights } from './data-rights';
setupRitewayBun();

test('closing the account says first what happens to Premium the member pays for', () => {
  const view = renderAccessible(
    <DataRights notices={{ exportData: null, erase: null }} />,
  );
  const text = view.textContent();
  assert({
    given: 'the close-account control',
    should:
      'say before the confirmation that a paid Premium is cancelled with Stripe (asked until it confirms), a payment it still takes is refunded, and the paid month is not',
    actual: [
      text.includes(
        'If you pay for Premium yourself, closing your account cancels it with Stripe; Daisy keeps asking until Stripe confirms. A payment Stripe still takes after you close is refunded. The rest of the month you paid for is not refunded.',
      ),
      text.indexOf('closing your account cancels it') <
        text.indexOf('I understand this cannot be undone.'),
    ],
    expected: [true, true],
  });
});
