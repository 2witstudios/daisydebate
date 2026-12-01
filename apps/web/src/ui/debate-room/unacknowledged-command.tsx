import { Button } from '../components/button/button';
import { HiddenFields } from '../form-action/hidden-fields';
import type { RoundFormState } from '../../features/round-runtime/command-form';
import { roundCommandFields } from '../../features/round-runtime/command-fields';
const fields = new Set([
  'version',
  'commandId',
  'expectedVersion',
  'type',
  'participantId',
  'confirmed',
  'ordinal',
  'position',
  // The segment a floor command names (INTX-7), the kind a request asks as,
  // and the request a grant takes (INTJ-3).
  'sequence',
  'kind',
  'requesterParticipantId',
  // Form state, not envelope: the retry posts exactly what was sent (ISSUE-838).
  'segment',
]);
/** Only the unresolved original envelope can be retried; fresh intent hints cannot replace it. */
export function UnacknowledgedCommand({
  answer,
  post,
  pending,
}: {
  readonly answer: RoundFormState;
  readonly post: (form: FormData) => void;
  readonly pending: boolean;
}) {
  if (
    answer.kind !== 'unacknowledged' ||
    !roundCommandFields(Object.entries(answer.values))
  )
    return null;
  return (
    <form
      action={post}
      aria-label="Retry unacknowledged command"
      aria-busy={pending}
      className="px-4 py-2"
    >
      <HiddenFields
        entries={Object.entries(answer.values).filter(([name]) =>
          fields.has(name),
        )}
      />
      <Button variant="secondary" size="room" type="submit" disabled={pending}>
        {pending ? 'Retrying…' : 'Retry command'}
      </Button>
    </form>
  );
}
