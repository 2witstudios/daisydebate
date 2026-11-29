'use client';

import type {
  AssistantDecision,
  AssistantPendingAction,
} from '@daisy/protocol/assistant-turn';
import { blockText } from '../../features/documents/document-edits';
import { Button } from '../components/button/button';

type Decide = (
  actionId: string,
  decision: Exclude<AssistantDecision, 'stale'>,
) => void;

/** A stored line's words; a line that is only a tag has none and is not shown. */
const wordsOf = (lines: readonly string[]) =>
  lines.map(blockText).filter((text) => text !== '');

const decidedText: Readonly<Record<AssistantDecision, string>> = {
  accepted: 'Applied',
  declined: 'Discarded',
  stale: 'The document changed, so this was not applied',
};

/** A change to an open document: what goes, what comes, and Apply or Discard. */
function ProposalCard({
  action,
  decision,
  onDecide,
}: {
  readonly action: Extract<AssistantPendingAction, { kind: 'proposal' }>;
  readonly decision: AssistantDecision | undefined;
  readonly onDecide: Decide;
}) {
  const removed = wordsOf(action.proposal.removed);
  const added = wordsOf(action.proposal.added);
  return (
    <li className="flex flex-col gap-1 rounded-sm border border-border-strong bg-background p-3 text-sm">
      <span className="text-xs font-strong tracking-wider text-hue-plum uppercase">
        Edit to {action.title}
      </span>
      {removed.map((line, index) => (
        <del key={`r${index}`} className="text-ink-faint">
          {line}
        </del>
      ))}
      {added.map((line, index) => (
        <ins key={`a${index}`} className="text-hue-teal no-underline">
          {line}
        </ins>
      ))}
      {removed.length === 0 && added.length === 0 ? (
        <span className="text-ink-muted">A change to the layout only.</span>
      ) : null}
      {decision ? (
        <span className="pt-1 text-xs font-strong text-ink-muted">
          {decidedText[decision]}
        </span>
      ) : (
        <div className="flex gap-2 pt-1">
          <Button
            variant="ai"
            size="room"
            type="button"
            onClick={() => onDecide(action.actionId, 'accepted')}
          >
            Apply
          </Button>
          <Button
            variant="secondary"
            size="room"
            type="button"
            onClick={() => onDecide(action.actionId, 'declined')}
          >
            Discard
          </Button>
        </div>
      )}
    </li>
  );
}

/** Something that cannot be undone: nothing happens unless the member says so. */
function ConfirmationCard({
  action,
  decision,
  onDecide,
}: {
  readonly action: Extract<AssistantPendingAction, { kind: 'confirmation' }>;
  readonly decision: AssistantDecision | undefined;
  readonly onDecide: Decide;
}) {
  return (
    <li className="flex flex-col gap-1 rounded-sm border border-border-strong bg-background p-3 text-sm">
      <span className="text-xs font-strong tracking-wider text-live uppercase">
        Needs your say
      </span>
      <span>{action.summary}? This cannot be undone.</span>
      {decision ? (
        <span className="pt-1 text-xs font-strong text-ink-muted">
          {decision === 'accepted' ? 'Confirmed' : 'Kept'}
        </span>
      ) : (
        <div className="flex gap-2 pt-1">
          <Button
            variant="danger"
            size="room"
            type="button"
            onClick={() => onDecide(action.actionId, 'accepted')}
          >
            Delete
          </Button>
          <Button
            variant="secondary"
            size="room"
            type="button"
            onClick={() => onDecide(action.actionId, 'declined')}
          >
            Keep it
          </Button>
        </div>
      )}
    </li>
  );
}

/** What the last turn left for the member to decide. */
export function PendingActions({
  pending,
  decisions,
  onDecide,
}: {
  readonly pending: readonly AssistantPendingAction[];
  readonly decisions: Readonly<Record<string, AssistantDecision>>;
  readonly onDecide: Decide;
}) {
  if (pending.length === 0) return null;
  return (
    <ul aria-label="Waiting for you" className="flex flex-col gap-2 px-3 pb-2">
      {pending.map((action) =>
        action.kind === 'proposal' ? (
          <ProposalCard
            key={action.actionId}
            action={action}
            decision={decisions[action.actionId]}
            onDecide={onDecide}
          />
        ) : (
          <ConfirmationCard
            key={action.actionId}
            action={action}
            decision={decisions[action.actionId]}
            onDecide={onDecide}
          />
        ),
      )}
    </ul>
  );
}
