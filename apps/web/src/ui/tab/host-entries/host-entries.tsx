import type { ReactNode } from 'react';
import {
  entryStatusLabels,
  type EntryStatus,
  type HostEntries as Read,
} from '../../../features/tab/entries';
import type { TimelineRail } from '../../../features/tab/tournament';
import { EntrySummary } from './entry-summary';
import { cn } from '../../cn';
import { PageHeader } from '../../components/page-header/page-header';
import { ActionButton } from '../action-control/action-control';
import { EventSwitcher } from '../event-switcher/event-switcher';
import { HostShell } from '../host-shell/host-shell';
import { ListCard, ListRow } from '../list-card/list-card';
import { EntriesTabs } from './entries-tabs';

/** Every entry, grouped by the responsible adult who answers for it. */
/** Accepted reads as done, one still waiting as live, an ended entry muted. */
const entryStatusTone: Readonly<Record<EntryStatus, string>> = {
  accepted: 'text-accent',
  not_answered: 'text-live',
  waiting_guardian: 'text-live',
  declined: 'text-ink-muted',
  withdrawn: 'text-ink-muted',
};

export function HostEntries({
  rail,
  entries,
  entriesHref,
  judgesHref,
  obligationEditor,
  notice,
  registration,
  decisions = {},
}: {
  readonly rail: TimelineRail;
  readonly entries: Read;
  readonly entriesHref: string;
  readonly judgesHref: string;
  readonly obligationEditor?: ReactNode;
  /** A status panel under the header: the hosting tier's entry limit (ADR 0149). */
  readonly notice?: ReactNode;
  /** Whether the event takes entries, and the control that opens or closes it. */
  readonly registration?: ReactNode;
  /** The accept and decline controls of each pending entry, by entry id. */
  readonly decisions?: Readonly<Record<string, ReactNode>>;
}) {
  return (
    <HostShell rail={rail} current="entries">
      <EventSwitcher event={entries.event} />
      <PageHeader title="Entries" lede={entries.lede} />
      {notice}
      {registration}
      <EntriesTabs
        counts={entries.tabs}
        selected="debaters"
        entriesHref={entriesHref}
        judgesHref={judgesHref}
      />
      {entries.groups.length > 10 ? (
        <EntrySummary entries={entries} decisions={decisions} />
      ) : (
        <ListCard>
          {entries.groups.map((group) => (
            <section key={group.name}>
              <h2 className="flex flex-wrap justify-between gap-x-4 border-b border-border bg-surface px-4 py-2 text-sm">
                <span>
                  <strong className="font-strong">{group.name}</strong>
                  {group.enteredBy === null
                    ? null
                    : ` · entered by ${group.enteredBy}`}
                </span>
                <span
                  className={cn(
                    group.short ? 'font-strong text-live' : 'text-ink-muted',
                  )}
                >
                  {group.summary}
                </span>
              </h2>
              <ul>
                {group.entries.map((entry) => (
                  <ListRow
                    key={entry.id}
                    title={entry.name}
                    facts={entry.facts}
                    trailing={
                      <>
                        <span
                          className={cn(
                            'text-sm font-strong',
                            entryStatusTone[entry.status],
                          )}
                        >
                          {entryStatusLabels[entry.status]}
                        </span>
                        {decisions[entry.id]}
                      </>
                    }
                  />
                ))}
                {group.more === null ? null : (
                  <li className="border-b border-border px-4 py-3 last:border-b-0">
                    <ActionButton size="small" action={group.more} />
                  </li>
                )}
              </ul>
            </section>
          ))}
        </ListCard>
      )}
      <p className="text-sm text-ink-muted">{entries.note}</p>
      {obligationEditor}
    </HostShell>
  );
}
