'use server';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { stayOn } from '../../../../../../features/forms/form-action';
import {
  done,
  refused,
  unacknowledged,
  type Done,
} from '../../../../../../features/forms/form-state';
import { runTabCommandForm } from '../../../../../../features/tab/command-form-action';
import {
  judgeInvitationAnswer,
  judgeInvitationEnvelope,
  judgeInvitationIntent,
  type JudgeInvitationContext,
} from '../../../../../../features/tab/judge-invitation-form';
import { requestRosterTarget } from '../../../../../../features/tab/page-reads';
import { hostRoutes } from '../../../../../../features/tab/routes';
import type { ReplayCommandAction } from '../../../../../../ui/form-action/replay-command-form';
import type { SettledCommandForm } from '../../../../../../features/tab/command-form-answer';
import { POST } from '../../../../../api/tab/judges-command/route';

type Answer = Awaited<ReturnType<ReplayCommandAction>>;

/** Invite one account, named by username, to judge the tournament. */
export async function inviteJudgeAction(
  context: JudgeInvitationContext,
  _previous: Answer,
  form: FormData,
): Promise<Answer | Done> {
  let intent;
  try {
    intent = judgeInvitationIntent(context, form);
  } catch {
    return refused(form, 'Enter a username and choose a listed school.');
  }
  const incoming = new Headers(await headers());
  let state: SettledCommandForm;
  try {
    const actorId = await requestRosterTarget({
      lobbyId: intent.context.lobbyId,
      username: intent.username,
    });
    if (actorId === null)
      return refused(
        form,
        'That account was not found, or you can no longer manage these judges.',
      );
    state = await runTabCommandForm<SettledCommandForm>({
      post: POST,
      incoming,
      path: `/api/tab/judges-command?${new URLSearchParams({ lobbyId: intent.context.lobbyId })}`,
      body: judgeInvitationEnvelope(intent, actorId),
      answer: (response) => judgeInvitationAnswer(form, response),
      refused: () =>
        refused(form, 'You cannot invite this person. Reload this page.'),
      unacknowledged: () => unacknowledged(form),
    });
  } catch {
    return unacknowledged(form);
  }
  if (state.kind !== 'accepted') return state;
  // Outside the try: a native post moves on by Next's thrown redirect, which
  // a catch would turn into a lost answer for an invitation that was saved.
  const path = hostRoutes.judges(intent.context.handle);
  revalidatePath(path);
  return stayOn(incoming, path) ?? done();
}
