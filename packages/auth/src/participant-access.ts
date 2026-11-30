import { ADMITTED_AGE_BANDS } from './age-floor';
import type { AgeBand } from '@daisy/protocol/ladder';
import type { BetaAccessState } from '@daisy/protocol/beta-access';
import type { AuthorizationCapability } from '@daisy/protocol/authorization';
import type { AccountAuthorizationFact } from './authorization-facts';

type AccountBetaState = NonNullable<AccountAuthorizationFact['beta']>['state'];
export { ADMITTED_AGE_BANDS };
/**
 * The one participant admission rule (ADR 0075): an approved beta account
 * under no suspension or ban (ADR 0103) whose durable age record meets the
 * account floor. A missing age record is no access. Identity, realtime and UI hints ask this, never the raw
 * facts.
 */
export function participantAccess(
  account: {
    readonly beta: { readonly state: AccountBetaState } | null;
    readonly ageBand: AgeBand | null;
    readonly restricted: boolean;
  } | null,
): boolean {
  return (
    account?.beta?.state === 'approved' &&
    !account.restricted &&
    ageAdmitted(account.ageBand)
  );
}
/** Whether a durable age band meets the account floor; no record never does. */
export function ageAdmitted(band: AgeBand | null): boolean {
  return band !== null && ADMITTED_AGE_BANDS.includes(band);
}
/**
 * ADR 0075: a member who is not, or no longer, admitted can always withdraw
 * their own footprint, never add to it or read others' content. These are
 * the exits and own cleanup, with the replay reads of their own commands.
 */
const withdrawals: readonly AuthorizationCapability[] = [
  'tournament.sponsorship.withdraw',
  'room.leave',
  'channel.leave',
  'social.block',
  'channel.reaction.remove',
  'channel.file.cleanup',
  'channel.invitation.decline',
  'channel.invitation.result',
  'channel.group.archive',
  'channel.group.result',
  // ISSUE-692: removing your own message and cancelling your own request or
  // invitation only shrink your own footprint.
  'channel.message.remove',
  'channel.request.cancel',
  // DEC-126: a survivor may always delete what they kept of an erased DM.
  'channel.retained.delete',
  'channel.request.result',
  'channel.invitation.cancel',
  // ADR 0072: declining a challenge only deletes a row naming the caller.
  'social.challenge.decline',
  'social.challenge.cancel',
  // Leaving an organization only ends the caller's own membership.
  'organization.membership.leave',
  // ADR 0143: reading, clearing and taking down your own public profile.
  'profile.public.read',
  'profile.public.withdraw',
];
/** A withdrawal: kept without admission, and never bounded for a minor. */
export const isWithdrawal = (capability: AuthorizationCapability): boolean =>
  withdrawals.includes(capability);
/**
 * The organizer rule (ADR 0974, DEC-568): an adult under no suspension or
 * ban who is admitted, or who waits at the invite gate, may start a club and
 * pay for its seats, and nothing else beyond the withdrawals. A paused
 * (revoked) account is not waiting, so it never organizes its way back in.
 */
export function organizerAccess(
  account: Parameters<typeof participantAccess>[0],
): boolean {
  return waitingOrAdmitted(account) && account?.ageBand === 'adult';
}
/**
 * Admitted, or waiting at the gate, under no suspension or ban and with an
 * age record at the account floor; an account without one keeps only the
 * withdrawals (ADR 0075).
 */
const waitingOrAdmitted = (
  account: Parameters<typeof participantAccess>[0],
): boolean =>
  (account?.beta?.state === 'approved' || account?.beta?.state === 'pending') &&
  !account.restricted &&
  ageAdmitted(account.ageBand);
/**
 * What the organizer rule admits a waiting account to: starting a club. The
 * capability itself decides age (`organizationCreation` denies `age-band`), so
 * a waiting teen is told the reason, not a bare refusal.
 */
const organizerCapabilities: readonly AuthorizationCapability[] = [
  'organization.create',
];
/** Whether a bound member holds a capability under the admission rule. */
export function admitsCapability(
  capability: AuthorizationCapability,
  account: Parameters<typeof participantAccess>[0],
): boolean {
  return (
    isWithdrawal(capability) ||
    participantAccess(account) ||
    (organizerCapabilities.includes(capability) && waitingOrAdmitted(account))
  );
}

/**
 * The same rule over a human principal's fenced access facts, as the
 * database hands them to a fenced command (Round, attendance, media).
 */
export function admitsPrincipalAccess(
  access: {
    readonly beta: BetaAccessState | null;
    readonly ageBand: AgeBand | null;
    readonly restricted: boolean;
  } | null,
): boolean {
  return participantAccess(
    access && {
      beta: access.beta && { state: access.beta },
      ageBand: access.ageBand,
      restricted: access.restricted,
    },
  );
}
