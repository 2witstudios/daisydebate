'use client';

import { useRef } from 'react';
import {
  controlClass,
  fieldClass,
  labelClass,
} from '../../components/form-field/form-field-class';
import {
  useFormResets,
  usePostedValues,
} from '../../form-action/posted-values';

/** Who tab staff invite to judge: an account, its school and whether it may chair. */
export function JudgeInvitationFields({
  schools,
}: {
  readonly schools: readonly {
    readonly id: string;
    readonly name: string;
  }[];
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const resets = useFormResets(anchor);
  const posted = usePostedValues();
  return (
    <div ref={anchor} className="flex flex-col gap-4">
      <p className="text-sm text-ink-muted">
        Invite an adult by their Daisy username. They join the judge pool when
        they accept on the tournament’s page.
      </p>
      <label className={fieldClass}>
        <span className={labelClass}>Username</span>
        <input
          key={`username ${resets}`}
          name="username"
          defaultValue={posted?.username}
          className={controlClass}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
          maxLength={32}
        />
      </label>
      {schools.length ? (
        <label className={fieldClass}>
          <span className={labelClass}>School</span>
          <select
            key={`school ${resets}`}
            name="school"
            defaultValue={posted?.school ?? ''}
            className={controlClass}
          >
            <option value="">Not from a school</option>
            {schools.map((school) => (
              <option key={school.id} value={school.id}>
                {school.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input type="hidden" name="school" value="" />
      )}
      <label className="flex items-center gap-2">
        <input
          key={`chair ${resets}`}
          type="checkbox"
          name="chair"
          defaultChecked={posted?.chair === 'on'}
        />
        May chair a panel
      </label>
    </div>
  );
}
