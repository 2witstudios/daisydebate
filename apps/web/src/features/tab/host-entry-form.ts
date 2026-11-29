import { z } from 'zod';
import { createAppError } from '@daisy/errors';
import { idSchema } from '@daisy/protocol/primitives';
import { parseUsername } from '@daisy/protocol/username';
import { entryCommandEnvelopeSchema } from '@daisy/protocol/lobby/entry-command';
import { singleFormField } from '../forms/form-state';
import {
  settledCommandForm,
  type SettledCommandForm,
} from './command-form-answer';
import { hostHandleSchema } from './host-handle';

/** Tab staff entering one adult, who answers for themself, in an event. */
const hostEntryContextSchema = z.strictObject({
  lobbyId: idSchema,
  handle: hostHandleSchema,
  eventId: idSchema,
  entriesVersion: z.int().positive(),
  commandId: idSchema,
  /** The division keys the form offered. */
  divisions: z.array(z.string().min(1).max(60)),
});
export type HostEntryContext = z.infer<typeof hostEntryContextSchema>;

type HostEntryIntent = {
  readonly context: HostEntryContext;
  readonly username: string;
  readonly name: string;
  readonly division: string | null;
};

/** Only a displayed division may be posted; the username is resolved at the edge. */
export const hostEntryIntent = (
  untrusted: HostEntryContext,
  form: FormData,
): HostEntryIntent => {
  const context = hostEntryContextSchema.parse(untrusted);
  const parsed = parseUsername(singleFormField(form, 'username'));
  const division = singleFormField(form, 'division');
  if (!parsed.ok || (division !== '' && !context.divisions.includes(division)))
    throw createAppError('VALIDATION');
  return {
    context,
    username: parsed.username,
    name: singleFormField(form, 'name').trim() || parsed.username,
    division: division || null,
  };
};

export const hostEntryEnvelope = (intent: HostEntryIntent, actorId: string) =>
  entryCommandEnvelopeSchema.parse({
    version: 1,
    commandId: intent.context.commandId,
    expected: { entries: intent.context.entriesVersion },
    command: {
      type: 'submit-entry',
      eventId: intent.context.eventId,
      name: intent.name,
      memberActorIds: [actorId],
      responsible: { kind: 'self' },
      division: intent.division,
    },
  });

const refusalWords = (refusal: string): string => {
  switch (refusal) {
    case 'version-conflict':
      return 'Entries changed. Reload this page before entering anyone.';
    case 'registration-closed':
      return 'Registration is closed. Open it before entering anyone.';
    case 'already-entered':
      return 'This person is already entered in this event.';
    case 'no-responsible-adult':
      return 'Only an adult can be entered here. A school or guardian enters a minor.';
    case 'age-band':
      return 'This person has no current age record.';
    case 'over-youth-age':
      return 'This person is too old for this tournament.';
    case 'under-open-age':
      return 'This person is not eligible under this tournament’s age rule.';
    case 'division-unknown':
    case 'division-ineligible':
      return 'This person cannot enter that division.';
    case 'entry-cap':
      return 'This event is full.';
    case 'slot-clash':
      return 'This person is already in an event at the same time.';
    case 'lobby-closed':
      return 'This tournament is closed.';
    default:
      return 'This entry could not be made. Check the username or reload this page.';
  }
};

export const hostEntryAnswer = (
  form: FormData,
  body: unknown,
): SettledCommandForm => settledCommandForm(form, body, refusalWords);
