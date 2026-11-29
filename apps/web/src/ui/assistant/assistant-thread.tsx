'use client';

import type { AssistantRefusal } from '@daisy/protocol/assistant-turn';
import type {
  PanelActivity,
  PanelEntry,
} from '../../features/assistant/panel/panel-state';
import { cn } from '../cn';
import { Icon } from '../components/icon/icon';

/** What the member is told when a tool was refused, where it is worth telling. */
const refusalText: Partial<Record<AssistantRefusal, string>> = {
  stale: 'the document had changed',
  'read-only': 'a saved page is not edited',
  'too-large': 'too large',
  limit: 'the drive is full',
  'url-not-seen': 'not an address it may open',
  budget: 'out of web requests for this turn',
  unavailable: 'not available here',
  'not-found': 'not found',
};

const outcomeText = (activity: PanelActivity): string | null => {
  switch (activity.outcome) {
    case 'running':
    case 'done':
      return null;
    case 'pending':
      return 'waiting for you';
    case 'failed':
      return 'did not finish';
    case 'refused':
      return activity.reason === 'held'
        ? 'not run'
        : ((activity.reason && refusalText[activity.reason]) ?? 'not done');
  }
};

/** One line per tool the Assistant used: what it did and how it went. */
function Activity({
  activity,
}: {
  readonly activity: readonly PanelActivity[];
}) {
  const shown = activity.filter((one) => one.summary !== '');
  if (shown.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 text-xs text-ink-muted">
      {shown.map((one) => {
        const note = outcomeText(one);
        return (
          <li
            key={one.callId}
            data-outcome={one.outcome}
            className={cn(
              'flex items-baseline gap-2',
              one.outcome === 'running' && 'text-hue-plum',
              (one.outcome === 'failed' || one.outcome === 'refused') &&
                'text-ink-faint',
            )}
          >
            <span aria-hidden="true">
              {one.outcome === 'done'
                ? '✓'
                : one.outcome === 'running'
                  ? '…'
                  : '–'}
            </span>
            <span>
              {one.summary}
              {note ? ` (${note})` : ''}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The Assistant's words, as the paragraphs it wrote. */
function Words({ text }: { readonly text: string }) {
  const paragraphs = text.split(/\n{2,}/).filter((part) => part.trim() !== '');
  return (
    <>
      {paragraphs.map((paragraph, index) => (
        <p
          // Paragraphs only ever grow at the end while a turn streams.
          key={index}
          className="leading-normal whitespace-pre-wrap"
        >
          {paragraph}
        </p>
      ))}
    </>
  );
}

/**
 * The conversation, oldest first, pinned to its newest entry: the column is
 * reversed, so it rests at the bottom as words arrive with no scripted scroll.
 */
export function AssistantThread({
  entries,
  working,
}: {
  readonly entries: readonly PanelEntry[];
  /** A turn is running and has shown nothing yet. */
  readonly working: boolean;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto">
      <ol className="flex flex-col gap-3 p-3">
        {entries.map((entry, index) =>
          entry.from === 'member' ? (
            <li
              key={index}
              className="ml-8 self-end rounded-md rounded-br-sm bg-surface-overlay px-3 py-2 text-sm whitespace-pre-wrap"
            >
              {entry.text}
            </li>
          ) : (
            <li key={index} className="flex flex-col gap-2 text-sm">
              <span className="inline-flex items-center gap-1 text-xs font-strong text-hue-plum">
                <Icon name="sparkle" size={13} />
                Assistant
              </span>
              <Words text={entry.text} />
              <Activity activity={entry.activity} />
            </li>
          ),
        )}
        {working ? (
          <li className="inline-flex items-center gap-1 text-xs font-strong text-hue-plum">
            <Icon name="sparkle" size={13} />
            Working…
          </li>
        ) : null}
      </ol>
    </div>
  );
}
