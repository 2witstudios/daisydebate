import type { BusinessOverview } from '@daisy/protocol/business-overview';
import {
  changeOf,
  countText,
  durationText,
  funnelOf,
  hoursSince,
  minimumBase,
  shareOf,
  steepestDrop,
} from './view';

/**
 * What the overview says needs a decision (docs/operations/business-overview.md), most urgent first.
 * `act` is something waiting on the owner or losing people now, `watch` is a
 * trend worth a look, and `good` is a result worth knowing has held. A rule
 * speaks only once it has enough cases to mean something, so a quiet week
 * never reads as a crisis.
 */
export type BusinessSignal = {
  readonly tone: 'act' | 'watch' | 'good';
  readonly title: string;
  readonly detail: string;
  /** The console page where the owner acts on it, when there is one. */
  readonly href?: string;
};

type Rule = (overview: BusinessOverview) => BusinessSignal | null;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${countText(count)} ${count === 1 ? one : many}`;

/** A pending account waits on the owner alone; two days is already long. */
const betaQueue: Rule = ({ beta, window }) => {
  if (beta.pending === 0 || beta.oldestPendingAt === null) return null;
  const waited = hoursSince(beta.oldestPendingAt, window.to);
  return {
    tone: waited >= 48 ? 'act' : 'watch',
    title: `${plural(beta.pending, 'account')} waiting for beta approval`,
    detail: `The oldest has waited ${durationText(waited)}. Nobody waiting can reach a Round.`,
    href: '/accounts?access=pending',
  };
};

const openReports: Rule = ({ trust, window }) => {
  if (trust.openNow === 0 || trust.oldestOpenAt === null) return null;
  const waited = hoursSince(trust.oldestOpenAt, window.to);
  return {
    tone: waited >= 72 ? 'act' : 'watch',
    title: `${plural(trust.openNow, 'report')} open`,
    detail: `The oldest was filed ${durationText(waited)} ago.`,
    href: '/reports',
  };
};

const failedRenewals: Rule = ({ revenue }) => {
  const pastDue = revenue.premium.pastDue + revenue.club.pastDue;
  return pastDue === 0
    ? null
    : {
        tone: 'act',
        title: `${plural(pastDue, 'subscription')} past due`,
        detail:
          'A renewal payment failed. These lapse unless the card is fixed.',
      };
};

const platformEndings: Rule = ({ rounds }) =>
  rounds.platformEnded.current === 0
    ? null
    : {
        tone: 'act',
        title: `The platform ended ${plural(rounds.platformEnded.current, 'Round')}`,
        detail: `These debates were lost to an outage or missing speech, not to the debaters. ${plural(rounds.incidents.current, 'incident')} in the window.`,
        href: '/security?view=errors',
      };

const abandonment: Rule = ({ rounds }) => {
  const ended =
    rounds.completed.current +
    rounds.abandoned.current +
    rounds.platformEnded.current;
  const share = shareOf(rounds.abandoned.current, ended);
  if (ended < minimumBase || share === null || share < 20) return null;
  return {
    tone: share >= 35 ? 'act' : 'watch',
    title: `${share}% of Rounds were abandoned`,
    detail: `${countText(rounds.abandoned.current)} of ${countText(ended)} Rounds that ended never reached a result.`,
  };
};

const emptyRooms: Rule = ({ rounds: { rooms } }) => {
  const share = shareOf(rooms.closedUnstarted, rooms.created.current);
  if (rooms.created.current < minimumBase || share === null || share < 40)
    return null;
  return {
    tone: 'watch',
    title: `${share}% of new Rooms closed without a Round`,
    detail: `${countText(rooms.closedUnstarted)} of ${countText(rooms.created.current)} Rooms never found the players to start.`,
  };
};

/**
 * A week is too short to judge a cohort's progress or whether debaters
 * return: both rules wait for a window long enough to mean something.
 */
const settled = (window: BusinessOverview['window']) => window.days >= 28;

const activationDrop: Rule = ({ activation, window }) => {
  if (!settled(window) || activation.signedUp < minimumBase) return null;
  const drop = steepestDrop(funnelOf(activation));
  if (!drop) return null;
  const share = shareOf(drop.step.lost, drop.before.accounts);
  if (share === null || share < 30) return null;
  return {
    tone: share >= 60 ? 'act' : 'watch',
    title: `${share}% of new accounts that ${stepPast[drop.before.key]} are lost ${lostBefore[drop.step.key]}`,
    detail: `${countText(drop.step.lost)} of the ${countText(drop.before.accounts)} new accounts that ${stepPast[drop.before.key]} went no further (${share}%).`,
  };
};
const lostBefore = {
  signedUp: 'at sign-up',
  claimedUsername: 'before claiming a username',
  approved: 'waiting for beta approval',
  onboarded: 'before finishing onboarding',
  seated: 'before taking a seat in a Round',
  completedRound: 'before finishing their first Round',
  completedSecondRound: 'after one Round',
} as const;
const stepPast = {
  signedUp: 'signed up',
  claimedUsername: 'claimed a username',
  approved: 'were approved',
  onboarded: 'finished onboarding',
  seated: 'took a seat',
  completedRound: 'completed a Round',
  completedSecondRound: 'completed a second Round',
} as const;

const returningDebaters: Rule = ({ people: { returning }, window }) => {
  const share = shareOf(returning.returned, returning.previousDebaters);
  if (
    !settled(window) ||
    returning.previousDebaters < minimumBase ||
    share === null
  )
    return null;
  const detail = `${countText(returning.returned)} of the ${countText(returning.previousDebaters)} members who debated in the window before debated again in this one.`;
  if (share < 30)
    return {
      tone: 'watch',
      title: `Only ${share}% of debaters came back`,
      detail,
    };
  if (share >= 50)
    return { tone: 'good', title: `${share}% of debaters came back`, detail };
  return null;
};

const checkoutLoss: Rule = ({ revenue }) => {
  const started = revenue.checkoutsStarted.current;
  const share = shareOf(revenue.checkoutsCompleted.current, started);
  if (started < 3 || share === null || share >= 50) return null;
  return {
    tone: 'watch',
    title: `${share}% of checkouts were completed`,
    detail: `${countText(started - revenue.checkoutsCompleted.current)} of ${countText(started)} members who opened a checkout did not pay.`,
  };
};

const renewalsOff: Rule = ({ revenue }) => {
  const off = revenue.premium.renewalOff + revenue.club.renewalOff;
  const active = revenue.premium.active + revenue.club.active;
  return off === 0
    ? null
    : {
        tone: 'watch',
        title: `${plural(off, 'subscriber')} turned renewal off`,
        detail: `${countText(off)} of ${countText(active)} active subscriptions end with their current period.`,
      };
};

const signups: Rule = ({ accounts: { signedUp } }) => {
  if (signedUp.previous < minimumBase) return null;
  const change = changeOf(signedUp);
  const moved = Math.abs(signedUp.current - signedUp.previous);
  if (moved / signedUp.previous < 0.25) return null;
  return {
    tone: change.direction === 'up' ? 'good' : 'watch',
    title: `Sign-ups ${change.direction === 'up' ? 'up' : 'down'} ${change.text.slice(1)}`,
    detail: `${countText(signedUp.current)} new accounts, against ${countText(signedUp.previous)} in the window before.`,
  };
};

/** At launch an invitation is the only way in, so its acceptance is growth itself. */
const invitationAcceptance: Rule = ({ invitations, window }) => {
  const sent = invitations.sent.current;
  const share = shareOf(invitations.accepted.current, sent);
  if (!settled(window) || sent < minimumBase || share === null) return null;
  const detail = `${countText(invitations.accepted.current)} of the ${countText(sent)} invitations sent in this window were accepted.`;
  if (share < 20)
    return {
      tone: 'watch',
      title: `Only ${share}% of invitations were accepted`,
      detail,
    };
  if (share >= 50)
    return {
      tone: 'good',
      title: `${share}% of invitations were accepted`,
      detail,
    };
  return null;
};

/** An invited member who never debates is a seat the inviter still waits on. */
const invitedWithoutRound: Rule = ({ invitations, window }) => {
  const accepted = invitations.accepted.current;
  const share = shareOf(invitations.reachedFirstRound.current, accepted);
  if (!settled(window) || accepted < minimumBase || share === null) return null;
  return share < 50
    ? {
        tone: 'watch',
        title: `Only ${share}% of invited members reached a Round`,
        detail: `${countText(accepted - invitations.reachedFirstRound.current)} of the ${countText(accepted)} members who accepted an invitation have not sat in a Round yet.`,
      }
    : null;
};

const trialConversion: Rule = ({ freeTrial, window }) => {
  const members = freeTrial.members.current;
  const share = shareOf(freeTrial.subscribed.current, members);
  if (!settled(window) || members < minimumBase || share === null) return null;
  const detail = `${countText(freeTrial.subscribed.current)} of the ${countText(members)} members who started the free trial in this window have bought Premium.`;
  if (freeTrial.subscribed.current === 0)
    return {
      tone: 'watch',
      title: 'No trial member has bought Premium',
      detail,
    };
  if (share >= 10)
    return {
      tone: 'good',
      title: `${share}% of trial members bought Premium`,
      detail,
    };
  return null;
};

const rules: readonly Rule[] = [
  betaQueue,
  openReports,
  failedRenewals,
  platformEndings,
  abandonment,
  activationDrop,
  emptyRooms,
  returningDebaters,
  invitationAcceptance,
  invitedWithoutRound,
  trialConversion,
  checkoutLoss,
  renewalsOff,
  signups,
];
const urgency = { act: 0, watch: 1, good: 2 } as const;

export function businessSignals(
  overview: BusinessOverview,
): readonly BusinessSignal[] {
  return rules
    .map((rule) => rule(overview))
    .filter((signal): signal is BusinessSignal => signal !== null)
    .sort((a, b) => urgency[a.tone] - urgency[b.tone]);
}
