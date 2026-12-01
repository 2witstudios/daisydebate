'use server';

import { revalidatePath } from 'next/cache';
import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { moveOn } from '../../../features/forms/form-action';
import {
  refusedWith,
  unacknowledged,
} from '../../../features/forms/form-state';
import {
  invitationEndedHref,
  type AcceptFormState,
} from '../../../features/member-invitations/accept-form';
import { requestInvitationOffer } from '../../../features/member-invitations/page-reads';
import { returnableDestination } from '../../../features/auth/redirect';

import { memberInvitationComposition } from '../../../features/member-invitations/composition';
import { INVITATION_COOKIE } from '../../../features/member-invitations/link-token';
import { inProcessFetch } from '../../../server/in-process-fetch';
import { processRoute } from '../../../server/process-app';

const acceptRoute = processRoute(
  memberInvitationComposition,
  (routes) => routes.accept,
);
const accepted = z.object({ kind: z.literal('accepted'), href: z.string() });
const refusal = z.object({ refusal: z.string() });

/** Why /beta could not admit with this invitation, in the words the invitee reads. */
const notAccepted =
  'That invitation could not be accepted: it ended, or it is for a different email address.';

/** The page's own `next`, posted with the form; untrusted, so validated by the caller. */
const nextOf = (form: FormData): string | undefined => {
  const next = form.get('next');
  return typeof next === 'string' ? next : undefined;
};

/**
 * Accept, from /beta (LAUNCH-13.3): POST /api/invitations/accept in process
 * with this request's headers, so its origin, session and budget gates all
 * apply, and the invitation's link comes from its own cookie. An accepted
 * invitation moves on to its arrival, with the spent link's cookie cleared;
 * a refusal is said in place. A lost answer is unacknowledged: the admission
 * may have committed, and /beta, read again, sends an admitted member on.
 */
export async function acceptInvitationAction(
  _previous: AcceptFormState,
  form: FormData,
): Promise<AcceptFormState> {
  const posted = form instanceof FormData ? form : new FormData();
  const invitationId = idSchema.safeParse(posted.get('invitationId'));
  if (!invitationId.success) return refusedWith({}, notAccepted);
  const incoming = new Headers(await headers());
  const response = await inProcessFetch(acceptRoute, incoming)(
    '/api/invitations/accept',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invitationId: invitationId.data }),
    },
  );
  const body: unknown = await response.json().catch(() => null);
  const answer = accepted.safeParse(body);
  if (response.ok && answer.success) {
    (await cookies()).delete(INVITATION_COOKIE);
    return moveOn(incoming, answer.data.href);
  }
  if (refusal.safeParse(body).success) {
    // The offer is read again, so the next invitation that can be accepted
    // replaces the one that ended. With none, the card goes, and /beta says
    // why in its place (ISSUE-1585).
    revalidatePath('/beta');
    if ((await requestInvitationOffer()) === null)
      return moveOn(
        incoming,
        invitationEndedHref(returnableDestination(nextOf(posted))),
      );
    return refusedWith({}, notAccepted);
  }
  // The admission may have committed: never say it failed.
  return unacknowledged(posted);
}
