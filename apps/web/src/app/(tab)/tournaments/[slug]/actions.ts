'use server';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { moveOn, stayOn } from '../../../../features/forms/form-action';
import {
  done,
  refused,
  unacknowledged,
  type Done,
} from '../../../../features/forms/form-state';
import { runTabCommandForm } from '../../../../features/tab/command-form-action';
import {
  answeredInvitationPath,
  judgeInvitationResponseAnswer,
  judgeInvitationResponseContextSchema,
  judgeInvitationResponseEnvelope,
  type JudgeInvitationResponseContext,
} from '../../../../features/tab/judge-invitation-response-form';
import { tabRoutes } from '../../../../features/tab/routes';
import { storedTournament } from '../read-tournament';
import type { ReplayCommandAction } from '../../../../ui/form-action/replay-command-form';
import type { SettledCommandForm } from '../../../../features/tab/command-form-answer';
import { POST } from '../../../api/tab/judges-command/route';

type Answer = Awaited<ReturnType<ReplayCommandAction>>;

/** An invited judge accepts or declines their own invitation. */
export async function answerJudgeInvitation(
  value: JudgeInvitationResponseContext,
  _previous: Answer,
  form: FormData,
): Promise<Answer | Done> {
  const parsed = judgeInvitationResponseContextSchema.safeParse(value);
  if (!parsed.success)
    return refused(form, 'Reload the tournament before answering.');
  const context = parsed.data;
  const incoming = new Headers(await headers());
  const state = await runTabCommandForm<SettledCommandForm>({
    post: POST,
    incoming,
    path: `/api/tab/judges-command?${new URLSearchParams({ lobbyId: context.lobbyId })}`,
    body: judgeInvitationResponseEnvelope(context),
    answer: (response) => judgeInvitationResponseAnswer(form, response),
    refused: () => refused(form, 'This invitation is unavailable.'),
    unacknowledged: () => unacknowledged(form),
  });
  if (state.kind !== 'accepted') return state;
  const tournament = tabRoutes.tournament(context.handle);
  revalidatePath(tournament);
  // Read again as the judge: their answer may have opened the tournament to
  // them, or closed the only part of it they could see.
  const readable =
    (await storedTournament(context.handle).catch(() => null)) !== null;
  const next = answeredInvitationPath(context.handle, readable);
  if (next !== tournament) return moveOn(incoming, next);
  return stayOn(incoming, tournament) ?? done();
}
