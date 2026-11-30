import type { BusinessOverview } from '@daisy/protocol/business-overview';
import { quietBusinessOverview } from '@daisy/protocol/business-overview-testing';

const weekly = (
  signups: readonly number[],
  debaters: readonly number[],
  spectators: readonly number[],
  completed: readonly number[],
) =>
  quietBusinessOverview.weeks.map((week, index) => ({
    ...week,
    signups: signups[index] ?? 0,
    activeDebaters: debaters[index] ?? 0,
    spectators: spectators[index] ?? 0,
    roundsCompleted: completed[index] ?? 0,
    roundsAbandoned: Math.round((completed[index] ?? 0) / 5),
  }));

/**
 * A beta in use: growing, with a slow approval queue, a leaky first Round,
 * and invited members who accept but do not yet debate.
 */
export const busyBusinessOverview: BusinessOverview = {
  ...quietBusinessOverview,
  accounts: {
    total: 1284,
    signedUp: { current: 212, previous: 148 },
    onboarded: { current: 131, previous: 97 },
    erased: { current: 3, previous: 1 },
  },
  beta: {
    pending: 37,
    oldestPendingAt: '2026-11-23T09:30:00.000Z',
    approved: { current: 160, previous: 121 },
    medianDecisionHours: 31,
  },
  activation: {
    signedUp: 212,
    claimedUsername: 188,
    approved: 160,
    onboarded: 131,
    seated: 58,
    completedRound: 49,
    completedSecondRound: 22,
  },
  invitations: {
    sent: { current: 84, previous: 51 },
    accepted: { current: 37, previous: 22 },
    reachedFirstRound: { current: 15, previous: 12 },
  },
  weeks: weekly(
    [18, 22, 25, 21, 30, 34, 31, 38, 44, 51, 58, 23],
    [9, 12, 12, 15, 19, 18, 24, 27, 26, 33, 41, 17],
    [4, 6, 9, 8, 12, 15, 14, 21, 25, 24, 30, 11],
    [7, 10, 9, 13, 16, 15, 21, 24, 22, 29, 36, 14],
  ),
  people: {
    debaters: { current: 96, previous: 71 },
    judges: { current: 14, previous: 9 },
    firstRound: { current: 41, previous: 30 },
    spectators: { current: 64, previous: 52 },
    returning: { previousDebaters: 71, returned: 38 },
  },
  rounds: {
    started: { current: 131, previous: 94 },
    completed: { current: 101, previous: 78 },
    abandoned: { current: 27, previous: 11 },
    platformEnded: { current: 2, previous: 0 },
    incidents: { current: 5, previous: 1 },
    withBot: { current: 34, previous: 30 },
    ranked: { current: 41, previous: 36 },
    casual: { current: 60, previous: 42 },
    medianMinutes: 38.4,
    formats: [
      { name: 'Lincoln-Douglas', completed: 44 },
      { name: 'Public Forum', completed: 27 },
      { name: 'Parliamentary', completed: 16 },
      { name: 'Custom formats', completed: 9 },
      { name: 'Policy', completed: 5 },
    ],
    rooms: {
      created: { current: 243, previous: 170 },
      started: 131,
      closedUnstarted: 98,
    },
  },
  revenue: {
    mrrMinor: 61200,
    premium: { active: 43, renewalOff: 6, pastDue: 2 },
    club: { active: 2, renewalOff: 0, pastDue: 0, seats: 18 },
    premiumStarted: { current: 13, previous: 8 },
    clubStarted: { current: 1, previous: 1 },
    checkoutsStarted: { current: 31, previous: 20 },
    checkoutsCompleted: { current: 14, previous: 9 },
    hostingPaid: { current: 3, previous: 1 },
    hostingPaidMinor: { current: 14700, previous: 4900 },
    refunds: { current: 1, previous: 0 },
    refundedMinor: { current: 1200, previous: 0 },
  },
  freeTrial: {
    usage: [
      { kind: 'ai_round', used: { current: 0, previous: 0 } },
      { kind: 'casual_ai_judge', used: { current: 48, previous: 30 } },
      { kind: 'round_analysis', used: { current: 17, previous: 12 } },
    ],
    members: { current: 64, previous: 40 },
    subscribed: { current: 9, previous: 6 },
  },
  features: {
    usage: [
      { kind: 'ai_round', reservations: { current: 88, previous: 71 } },
      { kind: 'casual_ai_judge', reservations: { current: 52, previous: 33 } },
      { kind: 'round_analysis', reservations: { current: 19, previous: 22 } },
    ],
    recordingsReady: { current: 46, previous: 39 },
    challengesSent: { current: 73, previous: 41 },
    challengesAccepted: { current: 38, previous: 25 },
    friendships: { current: 92, previous: 60 },
    follows: { current: 27, previous: 4 },
    reactions: { current: 410, previous: 388 },
  },
  demand: {
    answered: 902,
    interests: [
      { choice: 'debate', accounts: 744 },
      { choice: 'coach', accounts: 121 },
      { choice: 'judge', accounts: 208 },
      { choice: 'watch', accounts: 356 },
    ],
    experience: [
      { choice: 'new', accounts: 187 },
      { choice: 'class', accounts: 402 },
      { choice: 'circuit', accounts: 251 },
      { choice: 'veteran', accounts: 62 },
    ],
    club: [
      { choice: 'joining', accounts: 318 },
      { choice: 'starting', accounts: 41 },
      { choice: 'own', accounts: 543 },
    ],
    topics: quietBusinessOverview.demand.topics.map((row, index) => ({
      ...row,
      accounts: [512, 301, 277, 340, 198, 264, 143, 229, 96, 188, 121, 77][
        index
      ]!,
    })),
    leagueRequests: { current: 4, previous: 1 },
    support: [
      { topic: 'problem', messages: { current: 12, previous: 7 } },
      { topic: 'question', messages: { current: 9, previous: 11 } },
      { topic: 'feedback', messages: { current: 6, previous: 2 } },
      { topic: 'account', messages: { current: 3, previous: 3 } },
      { topic: 'safety', messages: { current: 0, previous: 1 } },
    ],
  },
  trust: {
    opened: { current: 9, previous: 4 },
    closed: { current: 6, previous: 4 },
    openNow: 4,
    oldestOpenAt: '2026-11-25T08:00:00.000Z',
    medianCloseHours: 19,
    reasons: [
      { reason: 'harassment', reports: 4 },
      { reason: 'hate', reports: 1 },
      { reason: 'cheating', reports: 2 },
      { reason: 'spam', reports: 1 },
      { reason: 'other', reports: 1 },
      { reason: 'not-my-parent', reports: 0 },
    ],
  },
};
