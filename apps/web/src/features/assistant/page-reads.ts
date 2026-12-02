import type { Identity } from '@daisy/auth';
import { requestApp } from '../../lib/page-reads';
import { isReleaseEnabled } from '../flags/server';

/**
 * Whether the Assistant answers this viewer, for a page's display: it is
 * configured and its release flag is open for them. Signed out or unreadable,
 * it does not. The turn route refuses on its own; this only shapes the page.
 */
export const assistantAvailableTo = (identity: Identity): Promise<boolean> =>
  identity.state === 'member' &&
  requestApp().config.ASSISTANT_POLICY !== undefined
    ? isReleaseEnabled('prep-assistant', identity.principal.userId).catch(
        () => false,
      )
    : Promise.resolve(false);
