'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { idSchema } from '@daisy/protocol/primitives';
import { stayOn } from '../../../features/forms/form-action';
import {
  done,
  formUnavailable,
  type FormState,
} from '../../../features/forms/form-state';
import { memberInvitationComposition } from '../../../features/member-invitations/composition';
import {
  inviteAnswerOf,
  inviteCommandOf,
  inviteRejected,
  inviteUnacknowledged,
  type InviteFormState,
} from '../../../features/member-invitations/invite-form';
import { inProcessFetch } from '../../../server/in-process-fetch';
import { processRoute } from '../../../server/process-app';

const createRoute = processRoute(
  memberInvitationComposition,
  (routes) => routes.create,
);
const withdrawRoute = processRoute(
  memberInvitationComposition,
  (routes) => routes.withdraw,
);

/**
 * Invite someone (LAUNCH-13.1), from /invitations or a Room's dialog: POST
 * /api/invitations in process with this request's headers, so its origin,
 * session, admission and budget gates all apply. The same-origin gate has
 * checked the Origin, so the shared link is built on it.
 */
export async function sendInvitationAction(
  _previous: InviteFormState,
  form: FormData,
): Promise<InviteFormState> {
  const posted = form instanceof FormData ? form : new FormData();
  const command = inviteCommandOf(posted);
  if (command === null) return inviteRejected(posted);
  const incoming = new Headers(await headers());
  const response = await inProcessFetch(createRoute, incoming)(
    '/api/invitations',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(command),
    },
  );
  if (!response.ok && response.status !== 409)
    return inviteUnacknowledged(posted);
  return inviteAnswerOf(
    await response.json(),
    posted,
    incoming.get('origin') ?? 'http://localhost',
  );
}

/**
 * Withdraw a waiting invitation, then show the list again: a native post is
 * sent back to it, a hydrated page stays and takes the refreshed list.
 */
export async function withdrawInvitationAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const posted = form instanceof FormData ? form : new FormData();
  const invitationId = idSchema.safeParse(posted.get('invitationId'));
  if (!invitationId.success) return formUnavailable(posted);
  const incoming = new Headers(await headers());
  const response = await inProcessFetch(withdrawRoute, incoming)(
    '/api/invitations/withdraw',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invitationId: invitationId.data }),
    },
  );
  if (!response.ok) return formUnavailable(posted);
  revalidatePath('/invitations');
  return stayOn(incoming, '/invitations') ?? done();
}
