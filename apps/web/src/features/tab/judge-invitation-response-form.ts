import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { judgeCommandEnvelopeSchema } from '@daisy/protocol/lobby/entry-command';
import { commandAction, type CommandAction } from './action';
import { tabRoutes } from './routes';
import { hostHandleSchema } from './host-handle';
import {
  settledCommandForm,
  type SettledCommandForm,
} from './command-form-answer';

/** An invited judge's own answer to a tournament's invitation. */
export const judgeInvitationResponseContextSchema = z.strictObject({
  lobbyId: idSchema,
  handle: hostHandleSchema,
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

/**
 * Where an answered invitation goes (INTAKE-10): back to the tournament when
 * the judge may still read it, as one who accepted into a participants-only
 * tournament may, and otherwise to the directory, never to a page that would
 * be a 404 to them now.
 */
export const answeredInvitationPath = (
  handle: string,
  readable: boolean,
): string => (readable ? tabRoutes.tournament(handle) : tabRoutes.tournaments);

/** Both answers to one invitation, each with its own command identity. */
export const judgeInvitationResponses = (
  tournament: {
    readonly id: string;
    readonly handle: string;
    readonly judgeInvitation: { readonly tournamentJudgeId: string } | null;
  },
  nextId: () => string,
): readonly CommandAction<JudgeInvitationResponseContext>[] => {
  const invitation = tournament.judgeInvitation;
  if (invitation === null) return [];
  return (['accept', 'decline'] as const).map((response) =>
    commandAction(
      responseLabels[response],
      {
        lobbyId: tournament.id,
        handle: tournament.handle,
        tournamentJudgeId: invitation.tournamentJudgeId,
        commandId: nextId(),
        response,
      },
      response === 'accept',
    ),
  );
};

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
