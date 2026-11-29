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

/** Who tab staff enter: an account by username, its entry name and division. */
export function HostEntryFields({
  divisions,
}: {
  readonly divisions: readonly {
    readonly key: string;
    readonly label: string;
  }[];
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const resets = useFormResets(anchor);
  const posted = usePostedValues();
  return (
    <div ref={anchor} className="flex flex-col gap-4">
      <p className="text-sm text-ink-muted">
        Enter an adult by their Daisy username. They are accepted at once and
        answer for themself; a school or guardian enters a minor.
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
      <label className={fieldClass}>
        <span className={labelClass}>Entry name (optional)</span>
        <input
          key={`name ${resets}`}
          name="name"
          defaultValue={posted?.name}
          className={controlClass}
          maxLength={120}
        />
      </label>
      {divisions.length ? (
        <label className={fieldClass}>
          <span className={labelClass}>Division</span>
          <select
            key={`division ${resets}`}
            name="division"
            defaultValue={posted?.division ?? ''}
            className={controlClass}
          >
            <option value="">No division</option>
            {divisions.map((division) => (
              <option key={division.key} value={division.key}>
                {division.label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input type="hidden" name="division" value="" />
      )}
    </div>
  );
}
