'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { idSchema } from '@daisy/protocol/primitives';
import { memberInvitationComposition } from '../../../features/member-invitations/composition';
import { INVITATION_COOKIE } from '../../../features/member-invitations/link-token';
import { inProcessFetch } from '../../../server/in-process-fetch';
import { processRoute } from '../../../server/process-app';

const acceptRoute = processRoute(
  memberInvitationComposition,
  (routes) => routes.accept,
);
const accepted = z.object({ kind: z.literal('accepted'), href: z.string() });

/**
 * Accept, from /beta (LAUNCH-13.3): POST /api/invitations/accept in process
 * with this request's headers, so its origin, session and budget gates all
 * apply, and the invitation's link comes from its own cookie. An accepted
 * invitation goes on to its arrival; anything else comes back to /beta,
 * which reads the account and its offer afresh.
 */
export async function acceptInvitationAction(form: FormData): Promise<void> {
  const invitationId = idSchema.safeParse(form.get('invitationId'));
  if (!invitationId.success) redirect('/beta');
  const response = await inProcessFetch(
    acceptRoute,
    new Headers(await headers()),
  )('/api/invitations/accept', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ invitationId: invitationId.data }),
  });
  const answer = response.ok ? accepted.safeParse(await response.json()) : null;
  if (!answer?.success) redirect('/beta?invitation=refused');
  // The link is spent; its cookie goes too, so a shared browser keeps nothing of it.
  (await cookies()).delete(INVITATION_COOKIE);
  redirect(answer.data.href);
}
