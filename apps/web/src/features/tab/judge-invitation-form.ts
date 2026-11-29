import { z } from 'zod';
import { createAppError } from '@daisy/errors';
import { idSchema } from '@daisy/protocol/primitives';
import { parseUsername } from '@daisy/protocol/username';
import { judgeCommandEnvelopeSchema } from '@daisy/protocol/lobby/entry-command';
import { singleFormField } from '../forms/form-state';
import {
  settledCommandForm,
  type SettledCommandForm,
} from './command-form-answer';
import { hostHandleSchema } from './host-handle';

/** Tab staff inviting one account to judge a tournament. */
const judgeInvitationContextSchema = z.strictObject({
  lobbyId: idSchema,
  handle: hostHandleSchema,
  commandId: idSchema,
  /** The schools the form offered as the judge's affiliation. */
  schools: z.array(idSchema),
});
export type JudgeInvitationContext = z.infer<
  typeof judgeInvitationContextSchema
>;

type JudgeInvitationIntent = {
  readonly context: JudgeInvitationContext;
  readonly username: string;
  readonly schoolOrganizationId: string | null;
  readonly chairQualified: boolean;
};

/** Only a displayed school may be posted; the username is resolved at the edge. */
export const judgeInvitationIntent = (
  untrusted: JudgeInvitationContext,
  form: FormData,
): JudgeInvitationIntent => {
  const context = judgeInvitationContextSchema.parse(untrusted);
  const parsed = parseUsername(singleFormField(form, 'username'));
  const school = singleFormField(form, 'school');
  if (!parsed.ok || (school !== '' && !context.schools.includes(school)))
    throw createAppError('VALIDATION');
  return {
    context,
    username: parsed.username,
    schoolOrganizationId: school || null,
    chairQualified: form.get('chair') === 'on',
  };
};

export const judgeInvitationEnvelope = (
  intent: JudgeInvitationIntent,
  actorId: string,
) =>
  judgeCommandEnvelopeSchema.parse({
    version: 1,
    commandId: intent.context.commandId,
    expected: {},
    command: {
      type: 'invite-judge',
      actorId,
      schoolOrganizationId: intent.schoolOrganizationId,
      chairQualified: intent.chairQualified,
    },
  });

const refusalWords = (refusal: string): string => {
  switch (refusal) {
    case 'already-invited':
      return 'This person is already invited or already a judge here.';
    case 'lobby-closed':
      return 'This tournament is closed.';
    default:
      return 'This invitation could not be sent. Check the username or reload this page.';
  }
};

export const judgeInvitationAnswer = (
  form: FormData,
  body: unknown,
): SettledCommandForm => settledCommandForm(form, body, refusalWords);
