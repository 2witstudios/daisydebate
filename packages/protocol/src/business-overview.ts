import { z } from 'zod';
import { usageKinds } from './billing';
import {
  clubChoices,
  experienceChoices,
  interestCategoryChoices,
  wantChoices,
} from './onboarding';
import { storedReportReasons } from './reports';
import { supportTopics } from './support-message';

/**
 * The business overview (docs/operations/business-overview.md): what the owner reads to decide where the
 * product needs work. Every value is a count, a sum or a median over the
 * whole population. It never carries an account, an actor, a Round, a
 * customer or any free text, so nothing in it identifies a person.
 */

/** The windows an overview may cover; each is compared with the one before it. */
export const businessWindowDays = [7, 28, 90] as const;
export type BusinessWindowDays = (typeof businessWindowDays)[number];

/** How many whole UTC weeks the trend covers, the current week included. */
export const businessTrendWeeks = 12;

export const businessOverviewQuerySchema = z.strictObject({
  days: z.coerce
    .number()
    .refine((days): days is BusinessWindowDays =>
      (businessWindowDays as readonly number[]).includes(days),
    ),
});

const count = z.int().nonnegative();
/** One measure in the chosen window and in the equal window before it. */
const comparedSchema = z.strictObject({ current: count, previous: count });
export type Compared = z.infer<typeof comparedSchema>;
const instant = z.iso.datetime();
const hours = z.number().nonnegative().nullable();

const tally = <Choice extends string>(choices: readonly Choice[]) =>
  z.array(z.strictObject({ choice: z.enum(choices), accounts: count }));

/**
 * The accounts created in the window, and how many of them reached each
 * later step by now. Each step counts the cohort's accounts that did it,
 * whatever else they did, so a later step may exceed an earlier one only
 * where the product allows that order.
 */
const activationSchema = z.strictObject({
  signedUp: count,
  claimedUsername: count,
  approved: count,
  onboarded: count,
  seated: count,
  completedRound: count,
  completedSecondRound: count,
});
export type BusinessActivation = z.infer<typeof activationSchema>;

const weekSchema = z.strictObject({
  /** The Monday the week starts on, 00:00 UTC. */
  weekStart: instant,
  signups: count,
  activeDebaters: count,
  spectators: count,
  roundsCompleted: count,
  roundsAbandoned: count,
});
export type BusinessWeek = z.infer<typeof weekSchema>;

const planSchema = z.strictObject({
  /** Current subscriptions whose period is paid. */
  active: count,
  /** Of the active, those whose renewal the member turned off. */
  renewalOff: count,
  /** Current subscriptions whose renewal payment failed. */
  pastDue: count,
});

/**
 * Member invitations sent in the window (ADR 0962), and by now how many were
 * accepted and how many of those people reached a first Round: the
 * invitation feature's own counts, the same the Accounts summary shows.
 */
const invitationsSchema = z.strictObject({
  sent: comparedSchema,
  accepted: comparedSchema,
  reachedFirstRound: comparedSchema,
});

/**
 * The free trial (ADR 0941): uses that still count, per kind, by when they
 * were reserved; the members whose first trial use fell in the window; and of
 * those, the members who have since started a paid Premium subscription.
 */
const freeTrialSchema = z.strictObject({
  usage: z.array(
    z.strictObject({ kind: z.enum(usageKinds), used: comparedSchema }),
  ),
  members: comparedSchema,
  subscribed: comparedSchema,
});

export const businessOverviewSchema = z.strictObject({
  window: z.strictObject({
    days: z.union(businessWindowDays.map((days) => z.literal(days))),
    from: instant,
    to: instant,
    previousFrom: instant,
  }),
  accounts: z.strictObject({
    /** Accounts that exist now, erased ones excluded. */
    total: count,
    signedUp: comparedSchema,
    onboarded: comparedSchema,
    erased: comparedSchema,
  }),
  beta: z.strictObject({
    pending: count,
    oldestPendingAt: instant.nullable(),
    approved: comparedSchema,
    /** Median wait from request to decision, for decisions in the window. */
    medianDecisionHours: hours,
  }),
  activation: activationSchema,
  invitations: invitationsSchema,
  weeks: z.array(weekSchema).length(businessTrendWeeks),
  people: z.strictObject({
    /** Distinct members seated to debate in a Round that started in the window. */
    debaters: comparedSchema,
    judges: comparedSchema,
    /**
     * Members whose first seat of any kind (debater, judge or moderator) in a
     * Round that started was in a Round that started in the window. The
     * invitations' "reached a first Round" also counts a seat in a Round that
     * never started: that is the invitation feature's own rule.
     */
    firstRound: comparedSchema,
    /** Distinct members whose latest visit to a watched Round is in the window. */
    spectators: comparedSchema,
    /** Of the previous window's debaters, those who debated again in this one. */
    returning: z.strictObject({ previousDebaters: count, returned: count }),
  }),
  rounds: z.strictObject({
    started: comparedSchema,
    completed: comparedSchema,
    abandoned: comparedSchema,
    /** Rounds the platform ended: it never recovered, or lost too much speech. */
    platformEnded: comparedSchema,
    incidents: comparedSchema,
    /** Completed Rounds with at least one bot seated. */
    withBot: comparedSchema,
    ranked: comparedSchema,
    casual: comparedSchema,
    /** Median minutes from start to end, for Rounds completed in the window. */
    medianMinutes: z.number().nonnegative().nullable(),
    /** Completed Rounds by format, most played first. */
    formats: z
      .array(z.strictObject({ name: z.string().max(200), completed: count }))
      .max(8),
    rooms: z.strictObject({
      created: comparedSchema,
      /** Of the Rooms created in the window, those that started a Round. */
      started: count,
      /** Of the Rooms created in the window, those closed without a Round. */
      closedUnstarted: count,
    }),
  }),
  revenue: z.strictObject({
    /** Monthly recurring revenue of active subscriptions, in US cents. */
    mrrMinor: count,
    premium: planSchema,
    club: planSchema.extend({ seats: count }),
    /** Member Premium subscriptions bought in the window whose first period was paid. */
    premiumStarted: comparedSchema,
    /** Club plans bought in the window whose first period was paid. */
    clubStarted: comparedSchema,
    checkoutsStarted: comparedSchema,
    checkoutsCompleted: comparedSchema,
    hostingPaid: comparedSchema,
    hostingPaidMinor: comparedSchema,
    refunds: comparedSchema,
    refundedMinor: comparedSchema,
  }),
  freeTrial: freeTrialSchema,
  features: z.strictObject({
    /** Use that still counts (a released reservation is not use), every source. */
    usage: z.array(
      z.strictObject({
        kind: z.enum(usageKinds),
        reservations: comparedSchema,
      }),
    ),
    /** Recordings made in the window, by when they began, that are ready now. */
    recordingsReady: comparedSchema,
    /** Challenges accepted in the window, by when the accepted challenge's Room opened. */
    challengesAccepted: comparedSchema,
    friendships: comparedSchema,
    follows: comparedSchema,
    reactions: comparedSchema,
  }),
  /** What members said they came for; every account, not the window's. */
  demand: z.strictObject({
    answered: count,
    interests: tally(wantChoices),
    experience: tally(experienceChoices),
    club: tally(clubChoices),
    topics: tally(interestCategoryChoices),
    leagueRequests: comparedSchema,
    support: z.array(
      z.strictObject({
        topic: z.enum(supportTopics),
        messages: comparedSchema,
      }),
    ),
  }),
  trust: z.strictObject({
    opened: comparedSchema,
    closed: comparedSchema,
    openNow: count,
    oldestOpenAt: instant.nullable(),
    medianCloseHours: hours,
    reasons: z.array(
      z.strictObject({ reason: z.enum(storedReportReasons), reports: count }),
    ),
  }),
});
export type BusinessOverview = z.infer<typeof businessOverviewSchema>;
