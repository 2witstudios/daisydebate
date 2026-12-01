import { Announcement } from '../components/announcement/announcement';
import Link from 'next/link';
import {
  canBuyPremium,
  type BillingSettings,
} from '../../features/billing/settings-view';
import { PurchaseConfirming, confirmingText } from './purchase-confirming';
import {
  monthlyPrice,
  premiumOfferPrice,
  premiumPriceNote,
} from '../../features/billing/premium-price';
import { Button } from '../components/button/button';
import { buttonClass } from '../components/button/button-class';
import { Icon } from '../components/icon/icon';
import { PageHeader } from '../components/page-header/page-header';
import { Panel } from '../components/panel/panel';
import { ReadingPage } from '../components/reading-page/reading-page';

const notices = {
  'purchase-pending': confirmingText,
  'billing-unavailable': 'Billing is unavailable. Try again.',
} as const;

const day = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
/** "17 Dec 2026" in UTC, the instant the verified period ends. */
function Day({
  at,
  strong = false,
}: {
  readonly at: string;
  readonly strong?: boolean;
}) {
  const text = day.format(new Date(at));
  return <time dateTime={at}>{strong ? <strong>{text}</strong> : text}</time>;
}

const secondary = `${buttonClass('secondary')} min-h-nav-target self-start`;

function Portal({
  children,
  variant = 'primary',
}: {
  readonly children: string;
  readonly variant?: 'primary' | 'secondary';
}) {
  return (
    <form action="/api/billing/portal" method="post" className="self-start">
      <Button type="submit" variant={variant}>
        {children}
      </Button>
    </form>
  );
}
function Terms() {
  return (
    <Link href="/premium" className={secondary}>
      Premium features and terms
    </Link>
  );
}
const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((word) => word[0] ?? '')
    .join('')
    .slice(0, 3)
    .toUpperCase();

function Checkout({ settings }: { readonly settings: BillingSettings }) {
  return canBuyPremium(settings) ? (
    <>
      <form action="/api/billing/checkout" method="post" className="self-start">
        <Button type="submit">Get Premium · {premiumOfferPrice}</Button>
      </form>
      {premiumPriceNote ? (
        <p className="text-sm text-ink-muted">{premiumPriceNote}</p>
      ) : null}
    </>
  ) : null;
}

function PlanPanel({ settings }: { readonly settings: BillingSettings }) {
  switch (settings.plan) {
    case 'premium':
      return (
        <Panel title="Daisy Premium">
          <div className="flex flex-col gap-3">
            {settings.priceMinor ? (
              <p className="text-lg">
                <strong>{monthlyPrice(settings.priceMinor)}</strong>
              </p>
            ) : null}
            <p>
              Renews <Day at={settings.renewsAt} />.
            </p>
            {settings.manageAvailable ? (
              <Portal>Manage billing or cancel</Portal>
            ) : null}
            <Terms />
          </div>
        </Panel>
      );
    case 'renewing':
      return (
        <Panel title="Daisy Premium · renewing">
          <div className="flex flex-col gap-3">
            {settings.priceMinor ? (
              <p className="text-lg">
                <strong>{monthlyPrice(settings.priceMinor)}</strong>
              </p>
            ) : null}
            <p>
              Your month ended on <Day at={settings.periodEndedAt} />. Stripe is
              taking the payment for the next one; this page updates once it
              has.
            </p>
            {settings.manageAvailable ? (
              <Portal>Manage billing or cancel</Portal>
            ) : null}
            <Terms />
          </div>
        </Panel>
      );
    case 'cancelled':
      return (
        <Panel title="Daisy Premium · cancelled">
          <div className="flex flex-col gap-3">
            <p>
              Renewal is off. Premium stays on until{' '}
              <Day at={settings.endsAt} strong />, then this becomes a free
              account.
            </p>
            <p className="text-sm text-ink-muted">
              After that, a Round analysis you already have stays readable while
              Daisy keeps it, and Recordings stay watchable under their
              visibility rules.
            </p>
            {settings.manageAvailable ? (
              <>
                <Portal>Keep Premium</Portal>
                <Portal variant="secondary">Manage billing</Portal>
              </>
            ) : null}
          </div>
        </Panel>
      );
    case 'granted':
      return (
        <Panel title="Daisy Premium">
          <div className="flex flex-col gap-3">
            <p>
              Premium is included with your beta access, so there is nothing to
              pay.
            </p>
            {settings.manageAvailable ? (
              <Portal variant="secondary">Manage billing</Portal>
            ) : null}
            <Terms />
          </div>
        </Panel>
      );
    case 'club-seat':
      return (
        <Panel title="Daisy Premium">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className="inline-flex size-10 items-center justify-center rounded-lg bg-surface-sunken text-xs font-bold"
              >
                {initials(settings.club.name)}
              </span>
              <div>
                <strong>Seat from {settings.club.name}</strong>
                <div className="text-sm text-ink-muted">
                  Coach: {settings.club.manager}
                </div>
              </div>
            </div>
            <p>
              Your club pays for your seat, so there is nothing to manage here.
              Ask your coach if you want to change it.
            </p>
            <Link href="/clubs" className={secondary}>
              Leave the club
            </Link>
            <Link href="/messages" className={secondary}>
              Message your coach
            </Link>
            <Terms />
          </div>
        </Panel>
      );
    case 'payment-due':
      return (
        <Panel title="Your last payment didn’t go through">
          <div className="flex flex-col gap-3">
            <p>
              Premium stays on until <Day at={settings.graceEndsAt} strong />.
              Update your card in Manage billing before then to keep it.
            </p>
            {settings.manageAvailable ? (
              <Portal>Update payment method</Portal>
            ) : null}
            <Terms />
          </div>
        </Panel>
      );
    case 'ended':
      return (
        <Panel title="Your Premium has ended">
          <div className="flex flex-col gap-3">
            <p>
              {settings.endedAt ? (
                <>
                  Premium ended on <Day at={settings.endedAt} />. This is a free
                  account now.
                </>
              ) : (
                'This is a free account now.'
              )}{' '}
              A Round analysis you already have stays readable while Daisy keeps
              it, and Recordings stay watchable under their visibility rules.
            </p>
            {settings.owed ? (
              <p>
                Your last payment is still owed. Pay it in Manage billing to get
                Premium back.
              </p>
            ) : null}
            <Checkout settings={settings} />
            {settings.manageAvailable ? (
              <Portal variant={settings.owed ? 'primary' : 'secondary'}>
                Manage billing
              </Portal>
            ) : null}
            <Terms />
          </div>
        </Panel>
      );
    case 'free':
      return (
        <Panel title="Free account">
          <div className="flex flex-col gap-3">
            <Checkout settings={settings} />
            {settings.manageAvailable ? (
              <Portal variant="secondary">Manage billing</Portal>
            ) : null}
            <Terms />
          </div>
        </Panel>
      );
  }
}

/** What Premium includes; bot debates are no part of it (BCS-7). */
const included = [
  ['Ask for analysis', 'On any Round you debated.'],
  ['AI judge', 'On the casual Rounds you host.'],
  ['Record and broadcast', 'Turn it on when you host a casual Room.'],
  ['Download Recordings', 'Any Recording you can watch.'],
] as const;

/** The checkout return once current server evidence shows Premium, never the return URL alone. */
function PremiumConfirmed({
  settings,
}: {
  readonly settings: Extract<BillingSettings, { plan: 'premium' }>;
}) {
  return (
    <Announcement
      as="section"
      kind="progress"
      className="flex flex-col gap-4 rounded-xl border border-border bg-surface-raised p-6"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="inline-flex size-12 items-center justify-center rounded-full bg-sage text-ink"
        >
          <Icon name="check" size={22} />
        </span>
        <h2 className="font-display text-2xl font-bold">You have Premium</h2>
      </div>
      <p>
        Payment confirmed.{' '}
        {settings.priceMinor ? (
          <>
            {monthlyPrice(settings.priceMinor)}, renewing{' '}
            <Day at={settings.renewsAt} />.{' '}
          </>
        ) : (
          <>
            Renewing <Day at={settings.renewsAt} />.{' '}
          </>
        )}
        A receipt is on its way to your email.
      </p>
      <div className="grid gap-3 narrow:grid-cols-2">
        {included.map(([title, body]) => (
          <div
            key={title}
            className="flex flex-col gap-1 rounded-lg bg-surface p-4"
          >
            <strong>{title}</strong>
            <span className="text-sm text-ink-muted">{body}</span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <Link
          href="/play"
          className={`${buttonClass('primary')} min-h-nav-target`}
        >
          Play a debate
        </Link>
        <Link href="/settings/billing" className={secondary}>
          Back to billing
        </Link>
      </div>
    </Announcement>
  );
}

/** Billing has no usage counters (PYL-10): the plan, its price and its dates. */
export function BillingSettingsPage({
  settings,
  notice,
  returned = false,
}: {
  readonly settings: BillingSettings | null;
  readonly notice?: string;
  /** Arrived from Checkout: confirmed only when current evidence is Premium. */
  readonly returned?: boolean;
}) {
  const confirmed = returned && settings?.plan === 'premium' ? settings : null;
  const message =
    returned || !notice || !Object.hasOwn(notices, notice)
      ? null
      : notices[notice as keyof typeof notices];
  return (
    <ReadingPage>
      <PageHeader title="Billing" />
      {returned && !confirmed ? <PurchaseConfirming /> : null}
      {message ? (
        <Announcement
          as="p"
          kind="progress"
          className="rounded-lg bg-surface-sunken px-4 py-3"
        >
          {message}
        </Announcement>
      ) : null}
      {!settings ? (
        <Panel title="Billing unavailable">
          <p>Try again.</p>
        </Panel>
      ) : confirmed ? (
        <PremiumConfirmed settings={confirmed} />
      ) : (
        <PlanPanel settings={settings} />
      )}
    </ReadingPage>
  );
}
