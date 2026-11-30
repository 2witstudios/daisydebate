import { assert, setupRitewayBun, test } from 'riteway/bun';
import { clubSeatOffer } from '../billing/club-price';
import { premiumOfferOnSale } from '../billing/premium-price';
import { planPrices } from './plan-prices';
setupRitewayBun();

test('planPrices', () => {
  assert({
    given: 'the Club seat offer Club Checkout verifies (ADR 0148)',
    should:
      'quote exactly that amount, so the marketing pages and the charge cannot drift (LAUNCH-19.2)',
    actual: planPrices.clubSeatMonthlyCents,
    expected: clubSeatOffer.unitAmount,
  });
  assert({
    given: 'the Premium offer on sale (DEC-514)',
    should: 'quote exactly that amount',
    actual: planPrices.premiumMonthlyCents,
    expected: premiumOfferOnSale.unitAmount,
  });
});
