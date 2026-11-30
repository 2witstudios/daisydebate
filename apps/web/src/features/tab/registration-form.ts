import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { settingCommandEnvelopeSchema } from '@daisy/protocol/lobby/setting-command';
import type { settingValueSchemas } from '@daisy/protocol/setting-values';
import {
  settledCommandForm,
  type SettledCommandForm,
} from './command-form-answer';
import { hostHandleSchema } from './host-handle';

/** Whether an event takes entries, as its `entry.registration` setting says. */
export type Registration = z.infer<
  (typeof settingValueSchemas)['entry.registration']
>;

const registrationContextSchema = z.strictObject({
  eventId: idSchema,
  settingsVersion: z.int().positive(),
  commandId: idSchema,
  handle: hostHandleSchema,
  /** The state the host is choosing. */
  state: z.enum(['open', 'closed']),
});
export type RegistrationContext = z.infer<typeof registrationContextSchema>;

/** What a host reads about an event's registration. */
export const registrationWords = (registration: Registration): string => {
  switch (registration.state) {
    case 'closed':
      return 'Registration is closed. Nobody can enter this event.';
    case 'open':
      return 'Registration is open. Debaters can enter this event.';
    case 'window':
      return `Registration opens ${utc(registration.opensAt)} and closes ${utc(registration.closesAt)}.`;
  }
};
const utc = (instant: string) =>
  `${instant.slice(0, 10)} ${instant.slice(11, 16)} UTC`;

/** The states a host may move this event's registration to. */
export const registrationChoices = (
  registration: Registration,
): readonly RegistrationContext['state'][] => {
  switch (registration.state) {
    case 'closed':
      return ['open'];
    case 'open':
      return ['closed'];
    case 'window':
      return ['open', 'closed'];
  }
};
export const registrationChoiceLabels: Readonly<
  Record<RegistrationContext['state'], string>
> = { open: 'Open registration', closed: 'Close registration' };

/** The bound context is revalidated; the displayed version is never refreshed on POST. */
export const registrationEnvelope = (untrusted: RegistrationContext) => {
  const context = registrationContextSchema.parse(untrusted);
  return settingCommandEnvelopeSchema.parse({
    version: 1,
    commandId: context.commandId,
    expected: { settings: context.settingsVersion },
    command: {
      type: 'set-setting',
      scope: { kind: 'event', id: context.eventId },
      key: 'entry.registration',
      value: { state: context.state },
      hold: 'default',
    },
  });
};

const refusalWords = (refusal: string): string => {
  switch (refusal) {
    case 'version-conflict':
      return 'This event’s settings changed. Reload this page before trying again.';
    case 'setting-enforced':
    case 'settings-inherited':
      return 'Registration is set above this event and cannot be changed here.';
    case 'lobby-closed':
      return 'This tournament is closed.';
    default:
      return 'Registration could not be changed. Reload this page.';
  }
};

export const registrationAnswer = (
  form: FormData,
  body: unknown,
): SettledCommandForm => settledCommandForm(form, body, refusalWords);
