import type { Identity } from '@daisy/auth';
import { systemId } from '@daisy/clock';
import { isTemporaryRefusal } from '@daisy/db/capacity';
import { errorCodeOf } from '@daisy/errors';
import { requestApp } from '../../lib/page-reads';
import { requestCompetitionAgeBand } from '../lobby/page-reads';
import { readOwnRecord } from '../profile/read-profile';
import { nextStep, type HeldRoom, type NextStep } from './next-step';
import { homeTrialLine, type HomeTrialLine } from './trial-line';

/** What a member's Home leads with: their next step and the trial line. */
type HomeLead = {
  readonly step: NextStep;
  readonly trial: HomeTrialLine;
};

/**
 * A member's Home lead (LAUNCH-14), from each owning feature's published
 * read: the Room they hold (read by the shell, passed in), the newest Room
 * invitation open to them, their own record, their free-trial standing and,
 * for a newcomer, who invited them (member invitations, ADR 0962).
 * Every input is optional: one that fails to read is absent, so Home never
 * meets an error boundary and never guesses, and the failure goes to the
 * error tracker unless it is a self-clearing pool refusal.
 */
export async function requestHomeLead(
  identity: Extract<Identity, { readonly state: 'member' }>,
  heldRoom: HeldRoom | null,
): Promise<HomeLead> {
  const app = requestApp();
  const now = app.clock.now();
  const absent =
    (route: string) =>
    (error: unknown): null => {
      if (!isTemporaryRefusal(error))
        app.reporter.capture(error, {
          requestId: systemId.next(),
          route,
          errorCode: errorCodeOf(error, 'INTERNAL'),
        });
      return null;
    };
  const caller = {
    userId: identity.principal.userId,
    actorId: identity.principal.actorId,
  };
  const [invitation, record, standing, ageBand] = await Promise.all([
    heldRoom
      ? null
      : app.database
          .readOwnOpenRoomInvitation({ inviteeActorId: caller.actorId, now })
          .catch(absent('home.room_invitation')),
    readOwnRecord(
      { store: app.database },
      { caller, username: identity.username, now },
    ).catch(absent('home.own_record')),
    app.database
      .readOwnTrialStanding(caller)
      .catch(absent('home.trial_standing')),
    // The page already read it (cached per render) and would have failed first.
    requestCompetitionAgeBand(),
  ]);
  // Who invited them matters only to a newcomer, so only a newcomer reads it.
  const inviter =
    record !== null && !record.finishedAny
      ? await app.database
          .readOwnInviter(caller.userId)
          .catch(absent('home.inviter'))
      : null;
  return {
    step: nextStep({ heldRoom, invitation, record, inviter }, now),
    trial: homeTrialLine(standing, ageBand),
  };
}
