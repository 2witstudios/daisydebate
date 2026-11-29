import { Announcement } from '../../../../ui/components/announcement/announcement';
import { analysisRequestNotice } from '../../../../features/round-analysis/request-notice';
import { floorProps } from './floor/floor-props';
import { BoundedDocuments } from '../../../../ui/documents/bounded-documents';
import { documentPrincipalOf } from '../../../../features/documents/document-principal';
import { requestHostedAudienceLink } from '../../../../features/audience-link/page-reads';
import { requestRoundRatings } from '../../../../features/ratings/page-reads';
import { RoundRatings } from '../../../../ui/ranked/round-ratings';
import { readPersistedBallot } from '../../judge/ballot/[roundId]/actions';
import type { Metadata } from 'next';
import Link from 'next/link';
import { nowMs, systemClock } from '@daisy/clock';
import { postRoundCallOffered } from '../../../../features/post-round-call/offered';
import { MediaPageLink } from '../../../../ui/round-media/media-page-link';
import { notFound, redirect } from 'next/navigation';
import { createAppError } from '@daisy/errors';
import { idSchema } from '@daisy/protocol/primitives';
import { isDebatingSeat } from '@daisy/protocol/seats';
import { type RoundView } from '@daisy/protocol/round-view';
import type { SearchParams } from '../../../../features/access/decision';
import { accessOrTemporary } from '../../../../features/access/page-access';
import { isLiveDebater } from '../../../../ui/debate-room/live-round';
import { spectatorKindOf } from '../../../../features/spectating/spectator-view';
import { DocumentManager } from '../../../../ui/documents/document-manager';
import { reconnectingRoundPage } from '../../../../ui/debate-room/round-reconnecting';
import { RoundReceipt } from '../../../../ui/rooms/round-receipt/round-receipt';
import { RoundResult } from '../../../../ui/round-result/round-result';
import {
  ResultUnavailable,
  resultPart,
  resultRetryOf,
} from '../../../../ui/round-result/result-part';
import { drawReconnectDelaySeconds } from '../../../../ui/debate-room/reconnect-delay';
import { audienceLinkPageHref } from '../../../../features/audience-link/audience-link';
import { RoundAnalysis } from '../../../../ui/round-analysis/round-analysis';
import { analysisShowsPanel } from '../../../../ui/round-analysis/round-analysis-view';
import { AiJudgeTrialOffer } from '../../../../ui/round-result/ai-judge-trial-offer';
import { isTemporaryRefusal } from '@daisy/db/capacity';
import { isRoundCompleted } from '@daisy/protocol/round';
import { temporarilyRefused } from '../../../../features/resource-sync/temporary-read';
import { transcriptLines } from '../../../../ui/round-result/result-view';

import {
  readPersistedRound,
  readPersistedAiJudgeTrial,
  readPersistedRoundAnalysis,
  reportRoundAction,
} from './actions';
import {
  reportAnswerText,
  reportNotice,
} from '../../../../features/content-moderation/submit-report';
import { ReportForm } from '../../../../ui/content-moderation/report-form';
import { readPersistedTranscript } from './read-persisted-transcript';
import { MediaDocument } from '../../../../ui/round-media/media-document';

export const metadata: Metadata = { title: 'Round' };
const nothing = { value: null, failure: null };
async function completedBallots(round: RoundView, member: boolean) {
  if (!member || round.status !== 'completed') return nothing;
  return resultPart(await readPersistedBallot(round.id), ({ view }) => view);
}
/**
 * Only a seated debater of a completed Round has a round analysis to read.
 * Its quotes come from the transcript read, never from the ballot read.
 */
async function ownAnalysis(round: RoundView, debater: boolean) {
  if (!debater || round.status !== 'completed')
    return [nothing, nothing] as const;
  const [result, transcript] = await Promise.all([
    readPersistedRoundAnalysis(round.id),
    readPersistedTranscript(round.id),
  ]);
  return [
    resultPart(result, ({ view }) => ({
      view,
      lines:
        transcript.kind === 'found' ? transcriptLines(transcript.value) : [],
    })),
    resultPart(transcript, () => null),
  ] as const;
}
export default async function RoundPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ id: string }>;
  readonly searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const access = await accessOrTemporary(`/rounds/${id}`, searchParams);
  if (access.kind === 'temporary') return reconnectingRoundPage();
  const { identity } = access;
  const reported = reportNotice((await searchParams).report);
  const reportFromRound = reportRoundAction.bind(null, id);
  if (!idSchema.safeParse(id).success) notFound();
  const result = await readPersistedRound(id);
  if (result.kind === 'missing') notFound();
  if (temporarilyRefused(result)) return reconnectingRoundPage();
  if (result.kind !== 'found') throw createAppError('INFRASTRUCTURE');
  if (
    identity.state === 'member' &&
    isLiveDebater(result.round, identity.principal.actorId)
  )
    redirect(`/rounds/${id}/room`);
  // A youth debater's linked adult watches their live Youth Round (ADR 0155).
  if (spectatorKindOf(result.round) === 'linked-adult')
    redirect(`/rounds/${id}/room`);
  const filePrincipal = documentPrincipalOf(identity);
  const ownsFiles =
    filePrincipal !== null &&
    result.round.participants.some(
      (p) => !('anonymous' in p) && p.actorId === filePrincipal.actorId,
    );
  const debater =
    identity.state === 'member' &&
    result.round.participants.some(
      (p) =>
        !('anonymous' in p) &&
        p.actorId === identity.principal.actorId &&
        isDebatingSeat(p.seat),
    );
  const [ballots, [analysis, transcript], judgeTrialUsed] = await Promise.all([
    completedBallots(result.round, identity.state === 'member'),
    ownAnalysis(result.round, debater),
    // Only its host may learn how a Round's AI judge was paid for (DEC-515).
    identity.state === 'member' &&
    result.round.viewerIsHost &&
    isRoundCompleted(result.round.status)
      ? readPersistedAiJudgeTrial(id)
      : false,
  ]);
  // Ratings are this page's content: refused, they must not read as none.
  const ratings = await requestRoundRatings(result.round).catch(
    (error: unknown) => {
      if (isTemporaryRefusal(error)) return 'refused' as const;
      throw error;
    },
  );
  if (ratings === 'refused') return reconnectingRoundPage();
  const retry = resultRetryOf([ballots, analysis, transcript]);
  const floor =
    identity.state === 'member'
      ? await floorProps(id, identity.principal.actorId, null, true)
      : null;
  const hostedLink = await requestHostedAudienceLink(id, identity);
  // A seated human may go back to the Round's post-round call (ADR 0127).
  const onCall =
    identity.state === 'member' &&
    postRoundCallOffered(result.round, nowMs(systemClock)) &&
    result.round.participants.some(
      (p) =>
        !('anonymous' in p) &&
        p.kind === 'human' &&
        p.actorId === identity.principal.actorId,
    );
  return (
    <>
      <MediaDocument />
      <RoundReceipt round={result.round}>
        {onCall ? (
          <MediaPageLink
            href={`/rounds/${id}/room`}
            className="text-sm font-strong underline"
          >
            Join the post-round call
          </MediaPageLink>
        ) : null}
        <RoundRatings view={ratings} />
        {floor ? (
          <Link href={`/rounds/${id}/floor`} className="text-sm underline">
            Round chat
          </Link>
        ) : null}
        {retry ? (
          <ResultUnavailable
            retrySeconds={
              retry === 'refresh' ? drawReconnectDelaySeconds() : null
            }
          />
        ) : null}
        {ballots.value ? (
          <RoundResult view={ballots.value} reportAction={reportFromRound} />
        ) : null}
        {ballots.value && judgeTrialUsed ? (
          <AiJudgeTrialOffer
            panelShown={
              analysis.value ? analysisShowsPanel(analysis.value.view) : false
            }
          />
        ) : null}
        {analysis.value ? (
          <RoundAnalysis
            roundId={id}
            notice={(await searchParams).analysis === analysisRequestNotice}
            view={analysis.value.view}
            lines={analysis.value.lines}
          />
        ) : null}
        {hostedLink ? (
          <Link href={audienceLinkPageHref(id)} className="text-sm underline">
            Share this Round by link
          </Link>
        ) : null}
        {identity.state === 'member' ? (
          <>
            {reported ? (
              <Announcement
                as="p"
                kind="progress"
                className="text-sm text-ink-muted"
              >
                {reportAnswerText(reported)}
              </Announcement>
            ) : null}
            <ReportForm
              targetKind="round"
              targetId={result.round.id}
              label="Report this round"
              action={reportFromRound}
            />
          </>
        ) : null}
      </RoundReceipt>
      {ownsFiles ? (
        <BoundedDocuments>
          <DocumentManager principalId={filePrincipal.userId} />
        </BoundedDocuments>
      ) : null}
    </>
  );
}
