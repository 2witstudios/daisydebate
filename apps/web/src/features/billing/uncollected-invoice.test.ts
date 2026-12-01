import { assert, setupRitewayBun, test } from 'riteway/bun';
import { uncollectedInvoiceStep } from './uncollected-invoice';

setupRitewayBun();

const invoice = (status: string, amountPaid: number, balance = 0) => ({
  object: 'invoice',
  status,
  amount_paid: amountPaid,
  starting_balance: balance,
});

test('closure cleanup ends only an invoice that moved no money (ISSUE-1588)', () => {
  assert({
    given:
      'a draft and an open renewal with nothing paid, a partly paid open one, and paid, void and uncollectible ones',
    should:
      'finalize the draft, void the open and the uncollectible one (still payable), and leave every invoice with money or already void alone, and a draft that would spend the customer’s credit',
    actual: [
      uncollectedInvoiceStep(invoice('draft', 0)),
      uncollectedInvoiceStep(invoice('open', 0)),
      uncollectedInvoiceStep(invoice('open', 500)),
      uncollectedInvoiceStep(invoice('paid', 1000)),
      uncollectedInvoiceStep(invoice('void', 0)),
      uncollectedInvoiceStep(invoice('uncollectible', 0)),
      uncollectedInvoiceStep({ object: 'invoice' }),
      uncollectedInvoiceStep(invoice('draft', 0, -500)),
      uncollectedInvoiceStep({
        object: 'invoice',
        status: 'draft',
        amount_paid: 0,
      }),
    ],
    expected: ['finalize', 'void', null, null, null, 'void', null, null, null],
  });
});
