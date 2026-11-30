import Link from 'next/link';
import {
  premiumOfferPrice,
  premiumPriceNote,
} from '../../features/billing/premium-price';
import { freeTrialText } from '../../features/pricing/free-trial-text';
import { buttonClass } from '../components/button/button-class';
import { PageHeader } from '../components/page-header/page-header';
import { Panel } from '../components/panel/panel';
import { ReadingPage } from '../components/reading-page/reading-page';

const primary = `${buttonClass('primary')} min-h-nav-target w-full whitespace-nowrap narrow:w-auto`;
const secondary = `${buttonClass('secondary')} min-h-nav-target self-start whitespace-nowrap`;

/**
 * What a viewer can do with Premium here: `buy` (a visitor, an unread plan,
 * or a member whose checkout is open), `holds` (Premium already, however it
 * is paid for) or `closed` (a member with no Premium whose checkout is not
 * open yet), or `owed` (Premium ended with its last invoice still unpaid at
 * Stripe: paying it in billing is the way back).
 */
export type PremiumOffer = 'buy' | 'holds' | 'closed' | 'owed';

function PremiumAction({ offer }: { readonly offer: PremiumOffer }) {
  switch (offer) {
    case 'buy':
      return (
        <Link href="/settings/billing" className={primary}>
          Get Premium · {premiumOfferPrice}
        </Link>
      );
    case 'holds':
      return (
        <>
          <p>
            <strong>You have Premium.</strong>
          </p>
          <Link href="/settings/billing" className={primary}>
            Manage billing
          </Link>
        </>
      );
    case 'closed':
      return (
        <p>
          <strong>Premium checkout isn’t open for your account yet.</strong>
        </p>
      );
    case 'owed':
      return (
        <>
          <p>
            <strong>Your last Premium payment is still owed.</strong>
          </p>
          <Link href="/settings/billing" className={primary}>
            Pay it in Billing
          </Link>
        </>
      );
  }
}

/** The free trial in words; null leaves its sentence out (DEC-515). */
const trial = freeTrialText();

/**
 * Premium pays for AI and capture while human play and official results stay
 * open. Recording a casual Round leads: watching a Round back is how a
 * debater studies it and improves. Premium is unlimited: no counters, only an
 * unseen fair-use ceiling (ADR 0146). Buying happens on the billing page,
 * which holds checkout; a viewer who already has Premium is told so and sent
 * to the same page to manage it, instead of being offered it; a member whose
 * checkout is not open yet is told so, instead of sent to a page with nothing
 * to buy.
 */
export function PremiumPage({
  comparePlans = false,
  offer = 'buy',
}: {
  /** Whether /pricing is open, so "Compare plans" has somewhere to go. */
  readonly comparePlans?: boolean;
  /** What this viewer can do with Premium (`PremiumOffer`). */
  readonly offer?: PremiumOffer;
} = {}) {
  return (
    <ReadingPage>
      <PageHeader
        title="Daisy Premium"
        lede="Watch your debates back, study them and improve."
        actions={
          comparePlans ? (
            <Link href="/pricing" className={secondary}>
              Compare plans
            </Link>
          ) : undefined
        }
      />
      <Panel
        title={`Premium · ${premiumOfferPrice}`}
        action={
          <Link href="/settings/billing" className={buttonClass('ghost')}>
            Billing
          </Link>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <p className="text-lg">
              <strong>Record your casual Rounds.</strong>
            </p>
            <p>A public Room can be broadcast too.</p>
          </div>
          <p>Premium also includes:</p>
          <ul className="flex list-disc flex-col gap-3 pl-5">
            <li>Round analysis whenever you ask.</li>
            <li>Unlimited casual AI judging.</li>
            <li>Download Recordings you are authorized to watch.</li>
          </ul>
          <p className="text-sm text-ink-muted">
            No counters to watch. A fair-use ceiling stops scripts and abuse;
            nobody debating for real will reach it.
          </p>
          {premiumPriceNote && offer === 'buy' ? (
            <p className="font-strong">{premiumPriceNote}</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <PremiumAction offer={offer} />
          </div>
        </div>
      </Panel>
      <Panel title="Human debate stays free">
        <div className="flex flex-col gap-3">
          <p>
            Play against other people for free. Ranked AI judging and access to
            existing ballots stay free under their normal permissions.
          </p>
          {trial ? <p>Each free account can try {trial}, once each.</p> : null}
          <Link href="/play" className={secondary}>
            Play a debate
          </Link>
        </div>
      </Panel>
      <Panel title="Your debates stay yours">
        <div className="flex flex-col gap-3">
          <p>
            Premium renews monthly. Cancel any time from Settings › Billing ›
            Manage billing; Premium stays on through the end of the month you
            paid for.
          </p>
          <p>
            Your delivered analysis stays readable to you after Premium ends,
            while its content is retained. Existing Recordings remain watchable
            under their visibility rules. Premium does not change who can access
            private content.
          </p>
        </div>
      </Panel>
    </ReadingPage>
  );
}
