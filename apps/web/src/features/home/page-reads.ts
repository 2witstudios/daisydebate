import type { Identity } from '@daisy/auth';
import { requestApp } from '../../lib/page-reads';
import { requestCompetitionAgeBand } from '../lobby/page-reads';
import { readOwnRecord } from '../profile/read-profile';
import { nextStep, type HeldRoom, type NextStep } from './next-step';
import { homeTrialLine, type HomeTrialLine } from './trial-line';

/** What a member's Home leads with: their next step and the trial line. */
export type HomeLead = {
  readonly step: NextStep;
  readonly trial: HomeTrialLine;
};

/**
 * A member's Home lead (LAUNCH-14), from each owning feature's published
 * read: the Room they hold (read by the shell, passed in), the newest Room
 * invitation open to them, their own record and their free-trial standing.
 * Every input is optional: one that fails to read is absent, and the store
 * logs it, so Home never meets an error boundary and never guesses.
 */
export async function requestHomeLead(
  identity: Extract<Identity, { readonly state: 'member' }>,
  heldRoom: HeldRoom | null,
): Promise<HomeLead> {
  const app = requestApp();
  const now = app.clock.now();
  const caller = {
    userId: identity.principal.userId,
    actorId: identity.principal.actorId,
  };
  const [invitation, record, standing, ageBand] = await Promise.all([
    heldRoom
      ? null
      : app.database
          .readOwnOpenRoomInvitation({ inviteeActorId: caller.actorId, now })
          .catch(() => null),
    readOwnRecord(
      { store: app.database },
      { caller, username: identity.username, now },
    ).catch(() => null),
    app.database.readOwnTrialStanding(caller).catch(() => null),
    requestCompetitionAgeBand().catch(() => null),
  ]);
  return {
    step: nextStep({ heldRoom, invitation, record }, now),
    trial: homeTrialLine(standing, ageBand),
  };
}
