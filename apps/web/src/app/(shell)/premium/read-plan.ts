import {
  billingSettingsSchema,
  canBuyPremium,
  holdsPremium,
  owesLastInvoice,
} from '../../../features/billing/settings-view';
import type { PremiumOffer } from '../../../ui/premium/premium-page';
import { requestIdentity } from '../../../lib/page-reads';
import { GET } from '../../api/billing/settings/route';
import { readOwnRoute } from '../../../server/render-read';

/** The accounts the billing settings route answers: a claimed username, whatever else is true of it. */
const claimed = new Set(['member', 'waitlisted', 'restricted']);

/**
 * What /premium offers this viewer. A visitor or an account still being set
 * up has no plan and is offered Premium (signing in leads to billing). An
 * account whose plan cannot be read sees the offer too, which leads to the
 * billing page and its own account of their plan. A member who holds Premium
 * is told so; one whose checkout is not open is told that, instead of being
 * sent to a page with nothing to buy.
 */
export async function requestPremiumOffer(): Promise<PremiumOffer> {
  if (!claimed.has((await requestIdentity()).state)) return 'buy';
  const settings = await readOwnRoute(
    GET,
    '/api/billing/settings',
    billingSettingsSchema,
  );
  if (settings === null) return 'buy';
  if (holdsPremium(settings)) return 'holds';
  if (owesLastInvoice(settings)) return 'owed';
  return canBuyPremium(settings) ? 'buy' : 'closed';
}
