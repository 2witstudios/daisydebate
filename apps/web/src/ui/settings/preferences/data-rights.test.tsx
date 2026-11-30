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
      'say before the confirmation that a paid Premium is cancelled at once, with no further charge and no refund of the paid month',
    actual: [
      text.includes(
        'If you pay for Premium yourself, closing your account cancels it at once. Nothing more is charged, and the rest of the month you paid for is not refunded.',
      ),
      text.indexOf('cancels it at once') <
        text.indexOf('I understand this cannot be undone.'),
    ],
    expected: [true, true],
  });
});
