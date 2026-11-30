import { usageKinds } from './billing';
import {
  businessOverviewSchema,
  businessTrendWeeks,
  type BusinessOverview,
} from './business-overview';
import {
  clubChoices,
  experienceChoices,
  interestCategoryChoices,
  wantChoices,
} from './onboarding';
import { storedReportReasons } from './reports';
import { supportTopics } from './support-message';

const none = { current: 0, previous: 0 };
const plan = { active: 0, renewalOff: 0, pastDue: 0 };
const WEEK_MS = 7 * 86_400_000;
/** Monday 2026-09-07, so the twelfth week starts 2026-11-23. */
const firstWeekMs = Date.UTC(2026, 8, 7);

/** A 28-day overview of a product nobody has used yet, ending 2026-11-29. */
export const quietBusinessOverview: BusinessOverview =
  businessOverviewSchema.parse({
    window: {
      days: 28,
      from: '2026-11-01T12:00:00.000Z',
      to: '2026-11-29T12:00:00.000Z',
      previousFrom: '2026-10-04T12:00:00.000Z',
    },
    accounts: { total: 0, signedUp: none, onboarded: none, erased: none },
    beta: {
      pending: 0,
      oldestPendingAt: null,
      approved: none,
      medianDecisionHours: null,
    },
    activation: {
      signedUp: 0,
      claimedUsername: 0,
      approved: 0,
      onboarded: 0,
      seated: 0,
      completedRound: 0,
      completedSecondRound: 0,
    },
    invitations: { sent: none, accepted: none, reachedFirstRound: none },
    weeks: Array.from({ length: businessTrendWeeks }, (_, week) => ({
      weekStart: new Date(firstWeekMs + week * WEEK_MS).toISOString(),
      signups: 0,
      activeDebaters: 0,
      spectators: 0,
      roundsCompleted: 0,
      roundsAbandoned: 0,
    })),
    people: {
      debaters: none,
      judges: none,
      firstRound: none,
      spectators: none,
      returning: { previousDebaters: 0, returned: 0 },
    },
    rounds: {
      started: none,
      completed: none,
      abandoned: none,
      platformEnded: none,
      incidents: none,
      withBot: none,
      ranked: none,
      casual: none,
      medianMinutes: null,
      formats: [],
      rooms: { created: none, started: 0, closedUnstarted: 0 },
    },
    revenue: {
      mrrMinor: 0,
      premium: plan,
      club: { ...plan, seats: 0 },
      premiumStarted: none,
      clubStarted: none,
      checkoutsStarted: none,
      checkoutsCompleted: none,
      hostingPaid: none,
      hostingPaidMinor: none,
      refunds: none,
      refundedMinor: none,
    },
    freeTrial: {
      usage: usageKinds.map((kind) => ({ kind, used: none })),
      members: none,
      subscribed: none,
    },
    features: {
      usage: usageKinds.map((kind) => ({ kind, reservations: none })),
      recordingsReady: none,
      challengesSent: none,
      challengesAccepted: none,
      friendships: none,
      follows: none,
      reactions: none,
    },
    demand: {
      answered: 0,
      interests: wantChoices.map((choice) => ({ choice, accounts: 0 })),
      experience: experienceChoices.map((choice) => ({ choice, accounts: 0 })),
      club: clubChoices.map((choice) => ({ choice, accounts: 0 })),
      topics: interestCategoryChoices.map((choice) => ({
        choice,
        accounts: 0,
      })),
      leagueRequests: none,
      support: supportTopics.map((topic) => ({ topic, messages: none })),
    },
    trust: {
      opened: none,
      closed: none,
      openNow: 0,
      oldestOpenAt: null,
      medianCloseHours: null,
      reasons: storedReportReasons.map((reason) => ({ reason, reports: 0 })),
    },
  });
