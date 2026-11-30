import type { ReactNode } from 'react';
import Link from 'next/link';
import type {
  JudgePanel,
  MatchHistoryEntry,
  MemberProfile,
} from '@daisy/protocol/member-profile';
import { twoSides } from '@daisy/protocol/seats';
import { sideName } from '../../../features/debate-room/seat-names';
import {
  offersFirstRound,
  type ProfileView,
} from '../../../features/profile/read-profile';
import { Avatar } from '../../components/avatar/avatar';
import { PremiumMark } from '../../components/premium-mark/premium-mark';
import { Badge } from '../../components/badge/badge';
import { buttonClass } from '../../components/button/button-class';
import { cn } from '../../cn';
import { liveHref } from '../../../features/watch/routes';
import { MediaPageLink } from '../../round-media/media-page-link';
import { profileHref } from '../../layout/app-shell/components/destinations';
import { playHref } from '../../../features/destinations/destinations';
import { ProfileActions } from '../profile-actions/profile-actions';
import { profilePhotoSrc } from '../photo-src';
import { recordResults } from '../record-result';

const card = 'flex flex-col gap-4 rounded-xl bg-surface p-6 shadow-1';
const heading = 'text-xs font-bold tracking-widest text-ink-muted uppercase';

const month = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });

const judges: Readonly<Record<JudgePanel, string>> = {
  ai: 'AI judge',
  human: 'Human judges',
  mixed: 'AI and human judges',
  none: 'No judge',
};

/**
 * The history row carries the member's side key but not its Round's declared
 * sides, so a side reads by the two-sided preset's names; any other key reads
 * as itself.
 */
const sideLabel = (side: string) => sideName(twoSides, side);

function Opponents({ entry }: { readonly entry: MatchHistoryEntry }) {
  if (entry.opponents.length === 0) return <span>No opponent</span>;
  return (
    <span>
      {'vs '}
      {entry.opponents.map((opponent, index) => (
        <span key={index}>
          {index > 0 ? ', ' : ''}
          {opponent.label === null ? (
            'Former member'
          ) : opponent.kind === 'bot' ? (
            `${opponent.label} (AI)`
          ) : (
            <>
              <Link
                href={profileHref(opponent.label)}
              >{`@${opponent.label}`}</Link>
              {opponent.closed ? ' (closed)' : null}
            </>
          )}
        </span>
      ))}
    </span>
  );
}

/** A Round's own page belongs to its seats; anyone else goes to its public page. */
const historyHref = (roundId: string, me: boolean) =>
  me ? `/rounds/${roundId}` : liveHref(roundId);

function HistoryRow({
  entry,
  me,
}: {
  readonly entry: MatchHistoryEntry;
  readonly me: boolean;
}) {
  const result = recordResults[entry.result];
  const title = entry.resolution ?? 'Ended before a resolution was chosen';
  return (
    <li className="flex flex-col gap-1 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <MediaPageLink
          href={historyHref(entry.roundId, me)}
          className="min-w-0 font-strong text-ink"
        >
          {title}
        </MediaPageLink>
        <span className="flex items-center gap-2">
          {me && entry.visibility !== 'public' ? (
            <Badge>{entry.visibility}</Badge>
          ) : null}
          <Badge tone={result.tone}>{result.label}</Badge>
        </span>
      </div>
      <p className="flex flex-wrap gap-x-2 text-sm text-ink-muted">
        <time dateTime={entry.completedAt}>{day(entry.completedAt)}</time>
        <span aria-hidden="true">·</span>
        <span>{sideLabel(entry.side)}</span>
        <span aria-hidden="true">·</span>
        <Opponents entry={entry} />
        <span aria-hidden="true">·</span>
        <span>{entry.forfeit ? 'By forfeit' : judges[entry.judges]}</span>
      </p>
    </li>
  );
}

function RecordSummary({ profile }: { readonly profile: MemberProfile }) {
  const { wins, losses } = profile.record;
  const figures = [
    { label: 'Wins', value: wins },
    { label: 'Losses', value: losses },
  ];
  return (
    <section aria-label="Record" className={card}>
      <h2 className={heading}>Record</h2>
      <dl className="flex flex-wrap gap-8">
        {figures.map((figure) => (
          <div key={figure.label} className="flex flex-col">
            <dt className="text-sm text-ink-muted">{figure.label}</dt>
            <dd className="font-display text-3xl font-bold tabular-nums">
              {figure.value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-ink-muted">
        From completed rounds, on every ladder. Rounds with no ruling are listed
        but not counted.
      </p>
    </section>
  );
}

/** Whether any completed Round counts on the record; a 0–0 card says nothing. */
const counted = (profile: MemberProfile) =>
  profile.record.wins + profile.record.losses > 0;

/**
 * An empty history page: an older page that ran out, someone else's
 * profile with no public Round, the owner's own first visit, which offers
 * its one way on, or an owner whose Rounds have no side to list.
 */
function EmptyHistory({
  profile,
  paged,
  lobbyHref,
}: {
  readonly profile: ProfileView;
  readonly paged: boolean;
  readonly lobbyHref: string;
}) {
  const empty = (text: string) => (
    <p className="text-base text-ink-muted">{text}</p>
  );
  if (paged) return empty('No older rounds.');
  if (!profile.me) return empty('No public rounds yet.');
  if (!offersFirstRound(profile, paged)) return empty('No rounds to list.');
  return (
    <div className="flex flex-col items-start gap-3">
      {empty('You have no completed rounds yet.')}
      <Link
        href={lobbyHref}
        className={cn(
          buttonClass('primary'),
          'no-underline hover:no-underline',
        )}
      >
        Find a round
      </Link>
    </div>
  );
}

/** What a live member chose to show; a closed account shows none of it. */
const shownOf = (profile: ProfileView) =>
  profile.closed
    ? { displayName: null, bio: null, photoId: null }
    : profile.shown;

/** Their display name above their username, or the username alone. */
function ProfileName({ profile }: { readonly profile: ProfileView }) {
  const { displayName } = shownOf(profile);
  const handle = `@${profile.username}`;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="min-w-0 font-display text-3xl leading-tight font-bold tracking-tight wrap-anywhere max-compact:text-2xl">
          {displayName ?? handle}
        </h1>
        {profile.premium ? <PremiumMark size={20} label="Premium" /> : null}
        {profile.me ? <Badge tone="accent">You</Badge> : null}
        {profile.closed ? <Badge tone="neutral">Closed</Badge> : null}
      </div>
      {displayName === null ? null : (
        <p className="text-base font-semibold wrap-anywhere text-ink-muted">
          {handle}
        </p>
      )}
    </>
  );
}

/**
 * Who the member is: their name, join month or closed notice, bio, photo and
 * actions.
 */
function ProfileHeader({
  profile,
  actions,
  reports,
}: {
  readonly profile: ProfileView;
  readonly actions?: ReactNode;
  readonly reports?: ReactNode;
}) {
  const { displayName, bio, photoId } = shownOf(profile);
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar
            name={displayName ?? profile.username}
            src={profilePhotoSrc(photoId, 512)}
            size="lg"
            nameVisible
          />
          <div className="flex min-w-0 flex-col gap-1">
            <ProfileName profile={profile} />
            <p className="text-base text-ink-muted">
              {profile.closed
                ? 'This account is closed. Its public rounds stay on the record.'
                : `Member since ${month(profile.memberSince)}`}
            </p>
            {bio ? (
              <p className="text-base whitespace-pre-line text-ink">{bio}</p>
            ) : null}
          </div>
        </div>
        <ProfileActions username={profile.username} me={profile.me}>
          {actions}
        </ProfileActions>
      </header>
      {profile.me || profile.closed ? null : reports}
    </>
  );
}

/**
 * A member's profile: who they are, their record and the rounds they have
 * debated. Only real data: everything here comes from the profile read.
 */
export function ProfilePage({
  profile,
  paged,
  actions,
  reports,
  ratings,
  liveRound = null,
  lobbyHref = playHref(null),
}: {
  readonly profile: ProfileView;
  /** Whether this is an older page of the history. */
  readonly paged: boolean;
  /** The viewer's actions toward this member, if any. */
  readonly actions?: ReactNode;
  /** The viewer's reports of this member's photo, display name and bio. */
  readonly reports?: ReactNode;
  /** Published rating display composed by the request page. */
  readonly ratings?: ReactNode;
  /** The owner's way to a first Round: their Lobby, on their standing lobby. */
  readonly lobbyHref?: string;
  /** The public Round they are live in, as the audience has reached it. */
  readonly liveRound?: { readonly href: string; readonly title: string } | null;
}) {
  const base = profileHref(profile.username);
  return (
    <div className="mx-auto flex w-full max-w-dash-column flex-col gap-6 px-6 pt-5 pb-8 max-compact:gap-4 max-compact:px-4">
      <ProfileHeader profile={profile} actions={actions} reports={reports} />
      {liveRound ? (
        <p className="text-base">
          <Link href={liveRound.href} className="font-strong">
            {`Watch live: ${liveRound.title}`}
          </Link>
        </p>
      ) : null}
      {ratings}
      {counted(profile) ? <RecordSummary profile={profile} /> : null}
      <section aria-label="Match history" className={card}>
        <h2 className={heading}>Match history</h2>
        {profile.history.length === 0 ? (
          <EmptyHistory profile={profile} paged={paged} lobbyHref={lobbyHref} />
        ) : (
          <ul className="divide-y divide-border">
            {profile.history.map((entry) => (
              <HistoryRow key={entry.roundId} entry={entry} me={profile.me} />
            ))}
          </ul>
        )}
        {paged || profile.nextBefore ? (
          <nav
            aria-label="Match history pages"
            className="flex flex-wrap gap-2"
          >
            {paged ? (
              <Link
                href={base}
                className={cn(
                  buttonClass('secondary'),
                  'no-underline hover:no-underline',
                )}
              >
                Newest rounds
              </Link>
            ) : null}
            {profile.nextBefore ? (
              <Link
                href={`${base}?before=${profile.nextBefore}`}
                className={cn(
                  buttonClass('secondary'),
                  'no-underline hover:no-underline',
                )}
              >
                Older rounds
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </div>
  );
}
