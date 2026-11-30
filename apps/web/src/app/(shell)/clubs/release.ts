import { notFound } from 'next/navigation';
import { awaitsApproval, type Identity } from '@daisy/auth';
import { isReleaseEnabled } from '../../../features/flags/server';

/**
 * Club pages answer as missing until `club-seats` is released to the viewer
 * (ADR 0148), a member or an organizer still waiting at the gate (ADR 0974).
 */
export async function requireClubRelease(identity: Identity): Promise<void> {
  const released = await isReleaseEnabled(
    'club-seats',
    identity.state === 'member' || awaitsApproval(identity)
      ? identity.principal.userId
      : null,
  ).catch(() => false);
  if (!released) notFound();
}
