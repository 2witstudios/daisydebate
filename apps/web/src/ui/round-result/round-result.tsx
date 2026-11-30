import type { RoundBallotRead } from '@daisy/protocol/round-ballot-read';
import { ballotPlanOf } from '../../features/round-ballots/presentation';
import { ballotEyebrowClass } from '../ballot/ballot-class';
import { ReportForm } from '../content-moderation/report-form';
import { BallotSummary } from '../ballot/ballot-summary/ballot-summary';
import { StoredBallotScores } from '../ballot/stored-ballot-scores';
import { TranscriptContent } from './transcript-content';
import { resultBallots, transcriptSections } from './result-view';

const cardClass = 'flex flex-col gap-4 rounded-xl bg-surface p-6 shadow-1';

/**
 * Why the round went the way it did: the judges' official decision, then the
 * transcript a seated reader may read. Round analysis is a separate product
 * with its own read and component; it never appears here.
 */
export function RoundResult({
  view,
  reportAction,
}: {
  readonly view: RoundBallotRead;
  readonly reportAction: (form: FormData) => void | Promise<void>;
}) {
  const ballots = resultBallots(view);
  const sections = transcriptSections(view);
  return (
    <>
      {ballots.length ? (
        <section aria-labelledby="result-decision" className={cardClass}>
          <div className="flex flex-col gap-1">
            <h2 id="result-decision" className="font-strong">
              The decision
            </h2>
            <p className="text-sm text-ink-muted">
              The judges’ ballots decide the round. Each says who judged: a
              human judge or the AI judge.
            </p>
          </div>
          {ballots.map((entry, index) => (
            // One group per ballot, named by its eyebrow, so its report and
            // scores say which ballot they belong to. Not a region: the
            // ballot inside is the region by its name (#919).
            <div
              key={entry.title}
              role="group"
              aria-labelledby={`result-ballot-${index}`}
              className="flex min-w-0 flex-col gap-4"
            >
              <p id={`result-ballot-${index}`} className={ballotEyebrowClass}>
                Official decision · {entry.author}
              </p>
              <BallotSummary
                title={entry.title}
                ballot={entry.ballot}
                plan={ballotPlanOf(view)}
                feedbackTitle={entry.feedbackTitle}
              />
              {entry.reportableFeedbackId ? (
                <ReportForm
                  targetKind="ballot_feedback"
                  targetId={entry.reportableFeedbackId}
                  label="Report this feedback"
                  action={reportAction}
                />
              ) : null}
              <StoredBallotScores
                title={`${entry.title} scores`}
                ballot={entry.ballot}
                plan={ballotPlanOf(view)}
              />
            </div>
          ))}
        </section>
      ) : null}
      {view.transcript ? (
        <section aria-labelledby="result-transcript" className={cardClass}>
          <h2 id="result-transcript" className="font-strong">
            Transcript
          </h2>
          {view.transcript.completeness === 'incomplete' ? (
            <p className="text-sm text-ink-muted">
              Some speech was not captured, so this transcript is incomplete.
            </p>
          ) : null}
          <TranscriptContent
            sections={sections}
            empty="No speech was captured."
          />
        </section>
      ) : null}
    </>
  );
}
