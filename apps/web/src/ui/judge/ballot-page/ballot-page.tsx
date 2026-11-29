'use client';
import { browserScheduler } from '../../edge/browser-time';
import { useDeliver } from '../../edge/use-answer';
import { Announcement } from '../../components/announcement/announcement';
import { drawnTopicLabel } from '../../../features/debate-room/vocabulary';
import Link from 'next/link';
import { StoredBallotScores } from '../../ballot/stored-ballot-scores';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { idle } from '../../../features/forms/form-state';
import type { RoundBallotRead } from '@daisy/protocol/round-ballot-read';
import {
  ballotDisplay,
  ballotPlanOf,
} from '../../../features/round-ballots/presentation';
import { outcomeText } from '../../ballot/outcome-text';
import {
  ballotFormFields,
  ballotUnavailable,
  type RoundBallotFormState,
} from '../../../features/round-ballots/form';
import {
  useFocusAfterAnswer,
  useFormAction,
  type FormAction,
} from '../../form-action/form-action';
import { BallotSummary } from '../../ballot/ballot-summary/ballot-summary';
import { PageHeader } from '../../components/page-header/page-header';
import { BallotEntry, roundBallotErrorId as errorId } from './ballot-entry';
import { BallotEvidence } from './ballot-evidence';
import { MediaPageLink } from '../../round-media/media-page-link';
import { BallotOpensNotice, useBallotOpensIn } from './ballot-opens';
import { BallotPoints } from './ballot-points';
import { BallotRules } from './ballot-rules';
import { useBallotDraft } from './use-ballot-draft';
import { useBallotRefresh } from './use-ballot-refresh';
import { postRoundCallOffered } from '../../../features/post-round-call/offered';
import { guideEntryLinks } from '../../../features/guides/entry-links';
const unanswered: RoundBallotFormState = idle();
/** Mounted above every canonical state, so an unknown acknowledgement always keeps its original retry. */
export function BallotPage({
  view,
  commandId: seedId,
  action,
  renderedAtMs,
}: {
  readonly view: RoundBallotRead;
  readonly commandId: string;
  readonly action: FormAction<RoundBallotFormState>;
  /** When the server rendered the page (epoch ms), for the settling countdown. */
  readonly renderedAtMs: number;
}) {
  const router = useRouter();
  const [commandId] = useState(seedId);
  const [answer, post, pending] = useFormAction<RoundBallotFormState>(
    action,
    unanswered,
    ballotUnavailable,
  );
  const fields = ballotFormFields(answer);
  const [rendered, setRendered] = useState({ answer, revision: 0 });
  // A settled refusal restores the submitted controls, including the native range inputs.
  // Keep the command/retry owner mounted while replacing only that editable field tree.
  if (rendered.answer !== answer)
    setRendered({ answer, revision: rendered.revision + 1 });
  useFocusAfterAnswer(answer, fields.error ? errorId : undefined, !pending);
  useDeliver(answer, (shown) => {
    if (shown.kind === 'recorded') router.refresh();
  });
  useBallotRefresh(
    view,
    pending || answer.kind === 'unacknowledged',
    renderedAtMs,
    router,
  );
  const plan = useMemo(() => ballotPlanOf(view), [view]);
  const display = ballotDisplay(view, answer);
  const draft = useBallotDraft(
    plan,
    view,
    display,
    fields.values,
    browserScheduler,
  );
  const own = display === 'retry' ? null : view.own?.ballot;
  const opensInMs = useBallotOpensIn(
    view.round,
    renderedAtMs,
    display === 'open',
  );
  return (
    <div className="mx-auto flex w-full max-w-reading flex-col gap-6 px-6 pt-5 pb-8 max-compact:gap-4 max-compact:px-4">
      <Link
        href="/judge"
        className="inline-flex min-h-10 items-center text-base font-strong"
      >
        Back to Judge
      </Link>
      <PageHeader
        title="Your ballot"
        lede={view.round.topic ?? drawnTopicLabel}
      />
      <BallotOpensNotice
        round={view.round}
        opensInMs={opensInMs}
        renderedAtMs={renderedAtMs}
      />
      {display === 'open' || display === 'waiting' ? (
        <BallotRules
          plan={plan}
          waitingOn={view.round.waitingOn}
          renderedAtMs={renderedAtMs}
        />
      ) : null}
      {display !== 'retry' && view.own ? (
        <BallotPoints
          rules={view.round.rules}
          points={view.own.pointsOfInformation}
        />
      ) : null}
      <BallotEntry
        display={display}
        view={view}
        answer={fields}
        fieldsRevision={`${rendered.revision}-${draft.restored ? 'draft' : 'fresh'}`}
        fieldValues={draft.values}
        onFieldsChange={draft.save}
        post={post}
        pending={pending}
        commandId={commandId}
        plan={plan}
        opensInMs={opensInMs}
      />
      {own ? (
        <BallotSummary title="Your recorded ballot" ballot={own} plan={plan} />
      ) : null}
      {own ? (
        <StoredBallotScores
          title="Your recorded scores"
          ballot={own}
          plan={plan}
        />
      ) : null}
      {display !== 'retry' && view.round.status === 'completed' ? (
        <Announcement as="p" kind="progress">
          Round outcome:{' '}
          {view.round.outcome
            ? outcomeText(plan, view.round.outcome)
            : 'No competitive outcome'}
        </Announcement>
      ) : null}
      {postRoundCallOffered(view.round, renderedAtMs) ? (
        <MediaPageLink
          href={`/rounds/${view.round.id}/room`}
          className="inline-flex min-h-10 items-center text-base font-strong"
        >
          Join the post-round call
        </MediaPageLink>
      ) : null}
      <Link
        href={`/judge/ballot/${view.round.id}`}
        prefetch={false}
        onClick={(event) => {
          event.preventDefault();
          router.refresh();
        }}
        className="inline-flex min-h-10 items-center text-base font-strong"
      >
        Refresh Round
      </Link>
      <MediaPageLink
        href={`/rounds/${view.round.id}`}
        className="inline-flex min-h-10 items-center text-base font-strong"
      >
        View Round
      </MediaPageLink>
      <Link
        href={guideEntryLinks.understandingABallot}
        className="inline-flex min-h-10 items-center text-base font-strong"
      >
        Understanding a Daisy ballot
      </Link>
      <BallotEvidence view={view} />
    </div>
  );
}
