import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  premiumOfferOnSale,
  premiumOfferPrice,
  premiumOffers,
  subscribedAmounts,
} from './premium-price';

setupRitewayBun();

test('Premium sells the launch offer while bot debates are held back (DEC-514)', () => {
  assert({
    given: 'the offer catalog',
    should:
      'sell USD 10 a month under its lookup key, and show it as $10/month',
    actual: [premiumOfferOnSale, premiumOfferPrice],
    expected: [
      { unitAmount: 1000, lookupKey: 'daisy_premium_monthly_usd_10' },
      '$10/month',
    ],
  });
});

test('every offer stays subscribable after it leaves sale (DEC-514)', () => {
  assert({
    given: 'the launch and full offers',
    should: 'accept both amounts on subscription, invoice and closure reads',
    actual: [...subscribedAmounts].sort(),
    expected: [premiumOffers.launch.unitAmount, premiumOffers.full.unitAmount],
  });
});
