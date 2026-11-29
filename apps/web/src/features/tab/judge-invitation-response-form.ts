import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { judgeCommandEnvelopeSchema } from '@daisy/protocol/lobby/entry-command';
import { commandAction, type CommandAction } from './action';
import {
  settledCommandForm,
  type SettledCommandForm,
} from './command-form-answer';

/** An invited judge's own answer to a tournament's invitation. */
export const judgeInvitationResponseContextSchema = z.strictObject({
  lobbyId: idSchema,
  handle: z.string().regex(/^[a-z0-9-]{1,64}$/),
  tournamentJudgeId: idSchema,
  commandId: idSchema,
  response: z.enum(['accept', 'decline']),
});
export type JudgeInvitationResponseContext = z.infer<
  typeof judgeInvitationResponseContextSchema
>;

const responseLabels = {
  accept: 'Accept and judge',
  decline: 'Decline',
} as const;

/** Both answers to one invitation, each with its own command identity. */
export const judgeInvitationResponses = (
  tournament: {
    readonly id: string;
    readonly handle: string;
    readonly judgeInvitation: { readonly tournamentJudgeId: string } | null;
  },
  nextId: () => string,
): readonly CommandAction<JudgeInvitationResponseContext>[] =>
  tournament.judgeInvitation === null
    ? []
    : (['accept', 'decline'] as const).map((response) =>
        commandAction(
          responseLabels[response],
          {
            lobbyId: tournament.id,
            handle: tournament.handle,
            tournamentJudgeId: tournament.judgeInvitation!.tournamentJudgeId,
            commandId: nextId(),
            response,
          },
          response === 'accept',
        ),
      );

export const judgeInvitationResponseEnvelope = (
  context: JudgeInvitationResponseContext,
) =>
  judgeCommandEnvelopeSchema.parse({
    version: 1,
    commandId: context.commandId,
    expected: {},
    command: {
      type:
        context.response === 'accept'
          ? 'accept-judge-invitation'
          : 'decline-judge-invitation',
      tournamentJudgeId: context.tournamentJudgeId,
    },
  });

export const judgeInvitationResponseAnswer = (
  form: FormData,
  body: unknown,
): SettledCommandForm =>
  settledCommandForm(form, body, (refusal) =>
    refusal === 'invitation-closed'
      ? 'This invitation was already answered. Reload this page.'
      : 'This invitation could not be answered. Reload this page.',
  );
