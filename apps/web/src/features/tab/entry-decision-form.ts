import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { entryCommandEnvelopeSchema } from '@daisy/protocol/lobby/entry-command';
import {
  settledCommandForm,
  type SettledCommandForm,
} from './command-form-answer';
import { hostHandleSchema } from './host-handle';

/** A host's answer to one pending entry. */
const entryDecisionContextSchema = z.strictObject({
  lobbyId: idSchema,
  handle: hostHandleSchema,
  eventId: idSchema,
  entryId: idSchema,
  entriesVersion: z.int().positive(),
  commandId: idSchema,
  decision: z.enum(['accept', 'decline']),
});
export type EntryDecisionContext = z.infer<typeof entryDecisionContextSchema>;

export const entryDecisionLabels: Readonly<
  Record<EntryDecisionContext['decision'], string>
> = { accept: 'Accept', decline: 'Decline' };

export const entryDecisionEnvelope = (untrusted: EntryDecisionContext) => {
  const context = entryDecisionContextSchema.parse(untrusted);
  return {
    lobbyId: context.lobbyId,
    envelope: entryCommandEnvelopeSchema.parse({
      version: 1,
      commandId: context.commandId,
      expected: { entries: context.entriesVersion },
      command: {
        type: context.decision === 'accept' ? 'accept-entry' : 'decline-entry',
        entryId: context.entryId,
      },
    }),
  };
};

const refusalWords = (refusal: string): string => {
  switch (refusal) {
    case 'version-conflict':
      return 'Entries changed. Reload this page before answering.';
    case 'entry-settled':
      return 'This entry was already answered. Reload this page.';
    case 'hosting-upgrade-required':
      return 'This tournament is at its entry limit. Upgrade hosting to accept more entries.';
    case 'slot-clash':
      return 'Someone in this entry is already in an event at the same time.';
    case 'age-band':
      return 'Someone in this entry has no current age record.';
    case 'over-youth-age':
      return 'Someone in this entry is too old for this tournament.';
    case 'under-open-age':
      return 'Someone in this entry is not eligible under this tournament’s age rule.';
    case 'lobby-closed':
      return 'This tournament is closed.';
    default:
      return 'This entry could not be answered. Reload this page.';
  }
};

export const entryDecisionAnswer = (
  form: FormData,
  body: unknown,
): SettledCommandForm => settledCommandForm(form, body, refusalWords);
