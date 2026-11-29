'use server';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import {
  judgeObligationEnvelope,
  judgeObligationAnswer,
  judgeObligationRefused,
  judgeObligationUnacknowledged,
  type JudgeObligationContext,
  type JudgeObligationState,
} from '../../../../../../features/tab/judge-obligation-form';
import { hostRoutes } from '../../../../../../features/tab/routes';
import { runTabCommandForm } from '../../../../../../features/tab/command-form-action';
import { moveOn, stayOn } from '../../../../../../features/forms/form-action';
import {
  done,
  refused,
  unacknowledged,
  type Done,
} from '../../../../../../features/forms/form-state';
import {
  registrationAnswer,
  registrationEnvelope,
  type RegistrationContext,
} from '../../../../../../features/tab/registration-form';
import {
  entryDecisionAnswer,
  entryDecisionEnvelope,
  type EntryDecisionContext,
} from '../../../../../../features/tab/entry-decision-form';
import {
  hostEntryAnswer,
  hostEntryEnvelope,
  hostEntryIntent,
  type HostEntryContext,
} from '../../../../../../features/tab/host-entry-form';
import { requestRosterTarget } from '../../../../../../features/tab/page-reads';
import type { ReplayCommandAction } from '../../../../../../ui/form-action/replay-command-form';
import type { SettledCommandForm } from '../../../../../../features/tab/command-form-answer';
import { POST } from '../../../../../api/tab/settings-command/route';
import { POST as entriesPOST } from '../../../../../api/tab/entries-command/route';

type Answer = Awaited<ReturnType<ReplayCommandAction>>;

/** The event's entries page, where every intake action leaves the host. */
const entriesOf = (handle: string, eventId: string) =>
  `${hostRoutes.entries(handle)}?event=${eventId}`;

const settled = (
  incoming: Headers,
  handle: string,
  eventId: string,
): Answer => {
  revalidatePath(hostRoutes.entries(handle));
  revalidatePath(hostRoutes.judges(handle));
  return stayOn(incoming, entriesOf(handle, eventId)) ?? done();
};

/** Open or close an event's registration through its `entry.registration` setting. */
export async function registrationAction(
  context: RegistrationContext,
  _previous: Answer,
  form: FormData,
): Promise<Answer | Done> {
  let envelope;
  try {
    envelope = registrationEnvelope(context);
  } catch {
    return refused(form, 'Reload this page before changing registration.');
  }
  const incoming = new Headers(await headers());
  const state = await runTabCommandForm<SettledCommandForm>({
    post: POST,
    incoming,
    path: '/api/tab/settings-command',
    body: envelope,
    answer: (response) => registrationAnswer(form, response),
    refused: () =>
      refused(form, 'You cannot change registration. Reload this page.'),
    unacknowledged: () => unacknowledged(form),
  });
  return state.kind === 'accepted'
    ? settled(incoming, context.handle, context.eventId)
    : state;
}

/** Accept or decline one pending entry. */
export async function entryDecisionAction(
  context: EntryDecisionContext,
  _previous: Answer,
  form: FormData,
): Promise<Answer | Done> {
  let bound;
  try {
    bound = entryDecisionEnvelope(context);
  } catch {
    return refused(form, 'Reload this page before answering this entry.');
  }
  const incoming = new Headers(await headers());
  const state = await runTabCommandForm<SettledCommandForm>({
    post: entriesPOST,
    incoming,
    path: `/api/tab/entries-command?${new URLSearchParams({ lobbyId: bound.lobbyId })}`,
    body: bound.envelope,
    answer: (response) => entryDecisionAnswer(form, response),
    refused: () =>
      refused(form, 'You cannot answer this entry. Reload this page.'),
    unacknowledged: () => unacknowledged(form),
  });
  return state.kind === 'accepted'
    ? settled(incoming, context.handle, context.eventId)
    : state;
}

/** Enter one adult, named by username, in the event. */
export async function hostEntryAction(
  context: HostEntryContext,
  _previous: Answer,
  form: FormData,
): Promise<Answer | Done> {
  let intent;
  try {
    intent = hostEntryIntent(context, form);
  } catch {
    return refused(form, 'Enter a username and choose a listed division.');
  }
  try {
    const actorId = await requestRosterTarget({
      lobbyId: intent.context.lobbyId,
      username: intent.username,
    });
    if (actorId === null)
      return refused(
        form,
        'That account was not found, or you can no longer manage these entries.',
      );
    const incoming = new Headers(await headers());
    const state = await runTabCommandForm<SettledCommandForm>({
      post: entriesPOST,
      incoming,
      path: `/api/tab/entries-command?${new URLSearchParams({ lobbyId: intent.context.lobbyId })}`,
      body: hostEntryEnvelope(intent, actorId),
      answer: (response) => hostEntryAnswer(form, response),
      refused: () =>
        refused(form, 'You cannot enter this person. Reload this page.'),
      unacknowledged: () => unacknowledged(form),
    });
    return state.kind === 'accepted'
      ? settled(incoming, intent.context.handle, intent.context.eventId)
      : state;
  } catch {
    return unacknowledged(form);
  }
}

export async function judgeObligationAction(
  context: JudgeObligationContext,
  _previous: JudgeObligationState,
  form: FormData,
): Promise<JudgeObligationState> {
  let envelope;
  try {
    envelope = judgeObligationEnvelope(context, form);
  } catch {
    return judgeObligationRefused(
      form,
      'Enter whole numbers: at least one entry per group and zero or more judges.',
    );
  }
  const incoming = new Headers(await headers());
  const state = await runTabCommandForm({
    post: POST,
    incoming,
    path: '/api/tab/settings-command',
    body: envelope,
    answer: (response) => judgeObligationAnswer(form, response),
    refused: () =>
      judgeObligationRefused(
        form,
        'You cannot change judge obligations. Reload this page.',
      ),
    unacknowledged: () => judgeObligationUnacknowledged(form),
  });
  if (state.kind !== 'accepted') return state;
  const path = `${hostRoutes.entries(context.handle)}?event=${context.eventId}`;
  revalidatePath(hostRoutes.entries(context.handle));
  return moveOn(incoming, path);
}
