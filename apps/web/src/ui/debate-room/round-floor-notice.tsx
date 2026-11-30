import { formatCountdown } from '../../lib/clock-display';
import { cn } from '../cn';
import type { RoundSnapshot } from './round';
import { interjectionWords } from '../../features/debate-room/vocabulary';

type Notice = {
  readonly tone: 'point' | 'protected' | 'info';
  readonly title: string;
  readonly body: string;
  /** A count that runs each second; shown, never announced. */
  readonly timer?: string;
};

/**
 * What the segment's interjection means to this seat now, in its kind's
 * words (INTX-18, INTJ-14): the holder's floor and its maximum, the requests
 * an answerer sees with their lapse, a requester's own lapse, and the
 * protected time before and after, each as a countdown.
 */
/** A title that may begin with a sentence's words ("the judge…") starts with a capital. */
const titled = (text: string) =>
  text.charAt(0).toLocaleUpperCase() + text.slice(1);

const interjectionNotice = (
  interjection: NonNullable<RoundSnapshot['interjection']>,
): Notice | null => {
  const { holder, requests, role, window, kind } = interjection;
  const words = interjectionWords[holder?.kind ?? kind];
  if (holder) {
    const clock = holder.clockStopped
      ? 'The speech clock is stopped until the floor returns.'
      : 'The speech clock keeps running.';
    return {
      tone: 'point',
      title:
        role === 'holder'
          ? `Your ${words.one}`
          : titled(`${holder.name} has the ${words.one}`),
      body:
        role === 'holder'
          ? `Your microphone is live. The floor returns when the timer runs out, or when you press ${words.done}.`
          : role === 'owner'
            ? `The floor comes back to you when the timer runs out, when they finish, or as soon as you press ${words.resume}. ${clock}`
            : clock,
      timer: formatCountdown(holder.remainingMs),
    };
  }
  const answerable = requests.filter((request) => request.kind === kind);
  if (answerable.length > 0 && (role === 'owner' || role === 'granter')) {
    const [first] = answerable;
    const lapses = first?.lapsesInMs ?? null;
    return {
      tone: 'point',
      title:
        answerable.length === 1 && first !== undefined
          ? titled(words.asks(first.name))
          : `${answerable.length} waiting: ${words.name.toLowerCase()}`,
      body: 'Give one the floor or decline them all. Each sits down by itself if nobody answers.',
      ...(lapses === null ? {} : { timer: formatCountdown(lapses) }),
    };
  }
  if (role === 'requesting')
    return {
      tone: 'point',
      title: `Your ${words.one} is waiting`,
      body: 'It is answered, or it lapses and you can ask again after a short wait.',
      ...(interjection.ownRequestLapsesInMs === null
        ? {}
        : { timer: formatCountdown(interjection.ownRequestLapsesInMs) }),
    };
  if (window === 'protected-start')
    return {
      tone: 'protected',
      title: 'Protected time',
      body: `${words.name} open in ${formatCountdown(interjection.opensInMs)}.`,
      timer: formatCountdown(interjection.opensInMs),
    };
  if (window === 'protected-end')
    return {
      tone: 'protected',
      title: 'Protected time',
      body: `${words.name} are closed for the rest of this speech.`,
    };
  return null;
};

/** Prep a side called while this segment runs (INTX-2). */
const prepNotice = (
  called: NonNullable<RoundSnapshot['prepCalled']>,
): Notice => ({
  tone: 'info',
  title: called.own
    ? 'Your side’s prep is called'
    : `${called.side} called prep`,
  body: `Prep before the ${called.before} starts the moment the ${called.after} ends.`,
});

const tones: Readonly<Record<Notice['tone'], string>> = {
  point: 'bg-butter text-forest',
  protected: 'bg-surface-overlay text-ink',
  info: 'bg-surface-raised text-ink border border-border',
};

/**
 * The floor's interjections and called prep, for this seat. It shows; the
 * room's announcer (`RoundAnnouncer`) says each change once, so nothing
 * here is a live region that would mount already holding its text.
 */
export function RoundFloorNotice({
  round,
}: {
  readonly round: Pick<RoundSnapshot, 'interjection' | 'prepCalled'>;
}) {
  const notices = [
    round.interjection ? interjectionNotice(round.interjection) : null,
    round.prepCalled ? prepNotice(round.prepCalled) : null,
  ].filter((notice) => notice !== null);
  if (notices.length === 0) return null;
  return (
    <div className="flex shrink-0 flex-col gap-2 px-4 pt-3">
      {notices.map((notice) => (
        <div
          key={notice.title}
          data-round-floor-notice={notice.tone}
          className={cn(
            'flex items-center gap-4 rounded-md px-4 py-3',
            tones[notice.tone],
          )}
        >
          <p className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="font-strong">{notice.title}</span>
            <span className="text-sm">{notice.body}</span>
          </p>
          {notice.timer ? (
            <span
              aria-hidden="true"
              className="text-xl font-strong tabular-nums"
            >
              {notice.timer}
            </span>
          ) : null}
        </div>
      ))}
    </div>
  );
}
