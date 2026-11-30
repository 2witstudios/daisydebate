'use client';

import type { ReactNode } from 'react';
import {
  destinationOf,
  formFields,
  formUnavailable,
  initialFormState,
  type FormState,
} from '../../features/forms/form-state';
import { useFocusAfterAnswer, useFormAction } from './form-action';
import { useMovedOn } from './use-moved-on';

export type FormStateAction = (
  state: FormState,
  form: FormData,
) => Promise<FormState>;

/** What an action form's body is given: the answer so far and whether it is busy. */
export type ActionFormBody = {
  readonly values: Readonly<Record<string, string>>;
  readonly error: string | undefined;
  readonly pending: boolean;
};

/**
 * A real POST to a server action: before hydration the
 * browser submits it to the same action. JavaScript adds the pending state
 * and navigates to the answered `next`. The typed values come back with a
 * refusal so nothing is lost.
 */
export function ActionForm({
  action,
  label,
  id,
  className,
  focusOnRefusal,
  onlyWhenLost = false,
  children,
}: {
  readonly action: FormStateAction;
  readonly label: string;
  /** Lets a submit button outside the form post it (its `form` attribute). */
  readonly id?: string;
  readonly className?: string;
  /** The element that takes focus once a refusal renders (ISSUE-107). */
  readonly focusOnRefusal?: string;
  /**
   * For one row's form among several: a refusal moves focus only if it was
   * lost, never away from where the member has since put it (ISSUE-1593).
   */
  readonly onlyWhenLost?: boolean;
  readonly children: (body: ActionFormBody) => ReactNode;
}) {
  const [answered, post, posting] = useFormAction(
    action,
    initialFormState,
    formUnavailable,
  );
  const next = destinationOf(answered);
  useMovedOn(next);
  const pending = posting || next !== undefined;
  const { values, error } = formFields(answered);
  useFocusAfterAnswer(
    answered,
    error === undefined ? undefined : focusOnRefusal,
    !pending,
    { onlyWhenLost },
  );
  return (
    <form
      action={post}
      id={id}
      aria-label={label}
      aria-busy={pending}
      className={className}
    >
      {children({ values, error, pending })}
    </form>
  );
}
