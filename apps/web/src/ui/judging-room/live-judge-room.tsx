'use client';
import '../../lib/zod-jitless';
import Link from 'next/link';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import type { RoundView } from '@daisy/protocol/round-view';
import { drawnTopicLabel } from '../../features/debate-room/vocabulary';
import type { RoundRead } from '../../features/round-runtime/read-round';
import { observedRoundOf } from '../../features/round-runtime/observed-round';
import {
  judgeBallotDue,
  judgeRoomStageOf,
} from '../../features/judge/judge-room-stage';
import { roundMediaSlot } from '../round-media/media-session';
import {
  clearAccountResumeRecords,
  leaveRound,
} from '../../features/rooms/resume-departure';
import { useSecond } from '../debate-room/use-second';
import { OpeningStatus } from '../debate-room/opening-strike';
import { useRoundTime } from '../debate-room/use-round-time';
import { RoundIncidentBanner } from '../debate-room/round-incident-banner';
import { RoundTimeNotice } from '../debate-room/round-time-notice';
import { useLiveRoundView } from '../debate-room/use-live-round-view';
import { RoundEndedNotice } from '../debate-room/round-ended';
import { useRoundMediaTab } from '../debate-room/use-round-media-tab';
import { useRoundEndedRoute } from '../debate-room/use-round-ended';
import { FreshnessNotice } from '../resource-sync/freshness-notice';
import { MediaPageLink } from '../round-media/media-page-link';
import { ObservedSpeechOrder } from '../round-observed/speech-order';
import { buttonClass } from '../components/button/button-class';
import { JudgeNow } from './judge-now';
import { JudgeInterjections } from './judge-interjections';
import { systemId } from '@daisy/clock';
import type { FormAction } from '../form-action/form-action';
import type { RoundFormState } from '../../features/round-runtime/command-form';
import {
  roundCommandIds,
  type RoundCommandIds,
} from '../../features/round-runtime/command-ids';
import { RoundClock } from '../debate-room/round-clock';
import { postRoundCallEndsAtMs } from '../../features/post-round-call/offered';

const eyebrowClass = 'text-xs font-bold tracking-wide text-ink-muted uppercase';
const cardClass = 'rounded-xl border border-border bg-surface-raised';

/**
 * The judge's live room. The server admits an actual own judge assignment;
 * media grants remain server-authoritative. The judge follows every step
 * from the same position reader the debaters use: the stage, its clock, who
 * has the floor, the speech order and each side's prep. Once the speeches
 * end the ballot is the one action; once the Round ends, the judge goes to
 * its result.
 */
export function LiveJudgeRoom({
  actorId,
  transcript,
  view: seed,
  read,
  socketUrl,
  renderedAtMs,
  commandAction,
  commandIds: seedIds,
}: {
  /** A judge's resume ends only by choosing to go; no command records that. */
  readonly actorId: string;
  /** Posts the judge's interjections (INTJ-9, INTJ-10); absent where a view only watches. */
  readonly commandAction?: FormAction<RoundFormState>;
  readonly commandIds?: RoundCommandIds;
  readonly transcript?: ReactNode;
  readonly view: RoundView;
  readonly read: () => Promise<RoundRead>;
  readonly socketUrl: string | null;
  readonly renderedAtMs: number;
}) {
  const { roundTime, wakeClock } = useRoundTime({
    renderedAtMs,
    clockUrl: `/api/rounds/${seed.id}/ballots`,
  });
  const [synced, driver] = useLiveRoundView({
    view: seed,
    read,
    socketUrl,
    onConnectionOpen: wakeClock,
  });
  const refresh = useCallback(() => driver?.signal(), [driver]);
  // A judge's accepted press shows at once; a refused or lost one reads afresh.
  const onAnswer = useCallback(
    (answer: RoundFormState) => {
      switch (answer.kind) {
        case 'acknowledged':
          driver?.accepted(answer.view);
          return;
        case 'refused':
        case 'unacknowledged':
          driver?.signal();
          return;
        case 'idle':
        case 'confirming':
        case 'moved':
          return;
      }
    },
    [driver],
  );
  const view = synced.value;
  const now = useSecond(renderedAtMs, roundTime);
  const tab = useRoundMediaTab(actorId, view);
  const [callEnded, setCallEnded] = useState(false);
  const endCall = useCallback(() => setCallEnded(true), []);
  const media = useMemo(
    () =>
      roundMediaSlot({
        onRefresh: refresh,
        roundTime,
        actorId,
        tab,
        onAccountChanged: clearAccountResumeRecords,
        onCallEnded: endCall,
      }),
    [refresh, roundTime, actorId, tab, endCall],
  );
  const ids = useMemo(
    () =>
      seedIds !== undefined && view.version === seed.version
        ? seedIds
        : roundCommandIds(() => systemId.next()),
    [view.version, seed.version, seedIds],
  );
  const callEndsAtMs = postRoundCallEndsAtMs(view);
  const onCall = !callEnded && callEndsAtMs !== null && now < callEndsAtMs;
  const ended = useRoundEndedRoute(view, onCall);
  if (ended)
    return (
      <RoundEndedNotice
        roundId={view.id}
        detail={
          view.status === 'completed'
            ? 'The result shows the decision and every ballot.'
            : undefined
        }
      />
    );
  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <h1 className="font-display text-2xl font-semibold">
        You’re judging this round
      </h1>
      <Link
        href="/lobby"
        prefetch={false}
        onClick={() => leaveRound(actorId, view.id)}
        className="ml-auto inline-flex min-h-room-target items-center font-strong"
      >
        Back to the lobby
      </Link>
    </div>
  );
  const resolution = (
    <section aria-labelledby="judge-resolution" className={`${cardClass} p-5`}>
      <h2 id="judge-resolution" className={eyebrowClass}>
        Resolution
      </h2>
      <p className="font-display text-xl wrap-anywhere">
        {view.topic ?? drawnTopicLabel}
      </p>
      <p className="text-sm text-ink-muted">
        The Affirmative argues for it; the Negative argues against it.
      </p>
    </section>
  );
  // The post-round call: the same room, with the Round's own steps behind it.
  if (onCall)
    return (
      <div className="mx-auto flex min-h-screen w-full max-w-dash-column flex-col gap-4 p-4">
        {header}
        {resolution}
        <FreshnessNotice freshness={synced.freshness} noun="round" />
        <section
          aria-labelledby="judge-call"
          className={`${cardClass} flex flex-wrap items-start justify-between gap-4 p-5`}
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className={eyebrowClass}>Now</p>
            <h2
              id="judge-call"
              className="font-display text-2xl font-semibold wrap-anywhere"
            >
              The round is over
            </h2>
            <p className="text-base">
              The call is open. The debaters can see and hear you. Not recorded.
            </p>
          </div>
          <RoundClock
            label="Call ends"
            remainingMs={callEndsAtMs - now}
            className="flex flex-col items-end leading-tight"
          />
        </section>
        {media(view)}
        <nav aria-label="Ballot and result" className="flex flex-wrap gap-4">
          <MediaPageLink
            href={`/rounds/${view.id}`}
            className="inline-flex min-h-room-target items-center font-strong"
          >
            View the round result
          </MediaPageLink>
        </nav>
      </div>
    );
  const observed = observedRoundOf(view, now);
  const stage = judgeRoomStageOf(observed, {
    drawSize: view.opening?.draw?.drawSize ?? null,
    waitingOn: view.waitingOn?.state ?? null,
  });
  const ballotHref = `/judge/ballot/${view.id}`;
  const judging = observed.stage === 'judging';
  const ballotFirst = judging && judgeBallotDue(view.waitingOn?.state ?? null);
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-dash-column flex-col gap-4 p-4">
      {header}
      {resolution}
      <FreshnessNotice freshness={synced.freshness} noun="round" />
      <RoundTimeNotice roundTime={roundTime} />
      <RoundIncidentBanner checkpoint={view.checkpoint} nowMs={now} />
      <JudgeNow
        observed={observed}
        stage={stage}
        action={
          ballotFirst ? (
            <Link
              href={ballotHref}
              prefetch={false}
              className={`${buttonClass('primary')} self-start`}
            >
              Open your ballot
            </Link>
          ) : null
        }
      />
      {observed.stage === 'strike' ? (
        <OpeningStatus view={view} nowMs={now} />
      ) : null}
      {commandAction ? (
        <JudgeInterjections
          view={view}
          actorId={actorId}
          nowMs={now}
          ids={ids}
          action={commandAction}
          onAnswer={onAnswer}
        />
      ) : null}
      {media(view)}
      <section
        aria-labelledby="judge-speeches"
        className={`${cardClass} flex flex-col gap-3 p-5`}
      >
        <h2 id="judge-speeches" className={eyebrowClass}>
          Speech order
        </h2>
        <ObservedSpeechOrder
          speeches={observed.speeches}
          labelledBy="judge-speeches"
        />
      </section>
      {transcript}
      <nav aria-label="Ballot and result" className="flex flex-wrap gap-4">
        {ballotFirst ? null : (
          <Link
            href={ballotHref}
            prefetch={false}
            className="inline-flex min-h-room-target items-center font-strong"
          >
            {judging ? 'Your ballot' : 'Preview your ballot'}
          </Link>
        )}
        <MediaPageLink
          href={`/rounds/${view.id}`}
          className="inline-flex min-h-room-target items-center font-strong"
        >
          View the round result
        </MediaPageLink>
      </nav>
    </div>
  );
}
