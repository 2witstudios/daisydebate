import { assert, setupRitewayBun, test } from 'riteway/bun';
import { invoiceStepError } from './invoice-step-error';

setupRitewayBun();

const status = (statusCode: number) =>
  Object.assign(Error('x'), { statusCode });

test('a finalize or void error reads as one fixed class (ISSUE-1588)', () => {
  assert({
    given: 'a 400, a 401, a 403, a 429, a 500 and an error with no status',
    should:
      'read refused, denied, denied, then unavailable for the rest, never a message',
    actual: [
      invoiceStepError(status(400)),
      invoiceStepError(status(401)),
      invoiceStepError(status(403)),
      invoiceStepError(status(429)),
      invoiceStepError(status(500)),
      invoiceStepError(Error('network')),
    ],
    expected: [
      'stripe-refused',
      'stripe-denied',
      'stripe-denied',
      'stripe-unavailable',
      'stripe-unavailable',
      'stripe-unavailable',
    ],
  });
});
