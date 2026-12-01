import Link from 'next/link';
import { businessWindowDays } from '@daisy/protocol/business-overview';
import {
  businessHref,
  businessQuery,
  whenText,
} from '../../features/business/view';
import { requireOperator } from '../../server/operator-gate';
import { adminRuntime } from '../../server/runtime';
import { NotPermitted, OperatorNav } from '../operator-nav';
import { Overview } from './overview';

export const dynamic = 'force-dynamic';

/** The owner's business overview (docs/operations/business-overview.md): aggregates only, read fresh. */
export default async function BusinessPage({
  searchParams,
}: {
  readonly searchParams: Promise<Readonly<Record<string, unknown>>>;
}) {
  const { operator, allowed } = await requireOperator('business.read');
  const nav = <OperatorNav name={operator.displayName} current="business" />;
  if (!allowed)
    return (
      <>
        {nav}
        <NotPermitted />
      </>
    );
  const { days } = businessQuery(await searchParams);
  const { commands } = adminRuntime();
  const read = commands
    ? await commands.client.readBusinessOverview(operator.id, days)
    : null;
  return (
    <>
      {nav}
      <div className="business">
        <div className="page-head">
          <div>
            <p className="eyebrow">Owner</p>
            <h1>Business</h1>
          </div>
          <div className="business-window">
            <nav aria-label="Window" className="segments">
              {businessWindowDays.map((option) => (
                <Link
                  key={option}
                  href={businessHref(option)}
                  aria-current={option === days ? 'page' : undefined}
                >
                  {option} days
                </Link>
              ))}
            </nav>
            {read?.kind === 'ok' ? (
              <p className="muted">
                As of {whenText(read.value.window.to)} UTC · compared with the{' '}
                {days} days before
              </p>
            ) : null}
          </div>
        </div>
        {read === null ? (
          <p role="status" className="notice">
            The participant app is not configured for this console, so there is
            nothing to read.
          </p>
        ) : read.kind === 'ok' ? (
          <Overview overview={read.value} />
        ) : (
          <p role="alert" className="badge-bad">
            The participant app could not read the overview
            {read.kind === 'rejected' ? ` (${read.code})` : ''}. Nothing here is
            a count of zero; try again.
          </p>
        )}
      </div>
    </>
  );
}
