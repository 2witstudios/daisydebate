'use client';
import { useId } from 'react';
import type { RoundView } from '@daisy/protocol/round-view';
import { roundControlIntents } from '../../features/round-runtime/control-intents';
import {
  roundCommandUnavailable,
  type RoundFormState,
} from '../../features/round-runtime/command-form';
import {
  commandIdOf,
  type RoundCommandIds,
} from '../../features/round-runtime/command-ids';
import { idle } from '../../features/forms/form-state';
import { useFormAction, type FormAction } from '../form-action/form-action';
import { FormError } from '../components/form-field/form-field';
import { CommandForm } from '../debate-room/round-command-actions';
import { UnacknowledgedCommand } from '../debate-room/unacknowledged-command';

const unanswered: RoundFormState = idle();

/**
 * A seated judge's interjection controls (INTJ-9, INTJ-10): Ask or Raise
 * hand, its withdrawal, and Done, exactly as the engine offers them, with
 * each countdown beside its button. Nothing shows where the format gives the
 * judge no interjection.
 */
export function JudgeInterjections({
  view,
  actorId,
  nowMs,
  ids,
  action,
  onAnswer,
}: {
  readonly view: RoundView;
  readonly actorId: string;
  readonly nowMs: number;
  readonly ids: RoundCommandIds;
  readonly action: FormAction<RoundFormState>;
  /** Applies an accepted answer's view at once, or asks for a fresh read. */
  readonly onAnswer: (answer: RoundFormState) => void;
}) {
  const [answer, post, pending] = useFormAction(
    action,
    unanswered,
    roundCommandUnavailable,
    onAnswer,
  );
  const control = useId();
  const intents = roundControlIntents(view, actorId, nowMs);
  if (intents.length === 0) return null;
  return (
    <section aria-label="Your floor requests" className="flex flex-wrap gap-3">
      {intents.map((intent) => (
        <CommandForm
          key={intent.key}
          intent={intent}
          commandId={commandIdOf(ids, intent.command)}
          version={view.version}
          segment={String(
            view.segments.find((s) => s.endedAt === null)?.sequence ?? '',
          )}
          post={post}
          answer={answer}
          pending={pending}
          control={control}
        />
      ))}
      <FormError error={answer.kind === 'refused' ? answer.error : undefined} />
      <UnacknowledgedCommand answer={answer} post={post} pending={pending} />
    </section>
  );
}
