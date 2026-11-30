import {
  businessOverviewSchema,
  businessTrendWeeks,
  type BusinessOverview,
  type BusinessWindowDays,
} from '@daisy/protocol/business-overview';
import { betaAccessStates } from '@daisy/protocol/beta-access';
import type { BillingMode } from '@daisy/protocol/billing-mode';
import {
  isEndedSubscription,
  subscriptionLifecycles,
  usageHoldingStates,
  usageKinds,
  type SubscriptionSettlement,
} from '@daisy/protocol/billing';
import {
  clubChoices,
  experienceChoices,
  interestCategoryChoices,
  wantChoices,
} from '@daisy/protocol/onboarding';
import { storedReportReasons } from '@daisy/protocol/reports';
import { roomStatus } from '@daisy/protocol/room-contract';
import { competitionTypes, roundStatus } from '@daisy/protocol/round';
import { seatKinds } from '@daisy/protocol/seats';
import { supportTopics } from '@daisy/protocol/support-message';
import { addMs } from '@daisy/clock';
import { createAppError } from '@daisy/errors';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { freeTrialUse } from './free-trial-held';
import { instrumented, type DatabaseEventSink } from './instrumented';
import { lifecycleSql, listedWord, listedWords } from './lifecycle-sql';
import {
  memberInvitationCountsSchema,
  memberInvitationCountsSql,
} from './member-invitations';
import { query } from './raw-rows';
import { actorKinds } from './schema/actors';
import { inTransaction, type Tx, type TxSource } from './tx';

const DAY_MS = 86_400_000;

/** The chosen window and the equal one before it, ending at `now`. */
function businessWindow(now: string, days: BusinessWindowDays) {
  const to = addMs(now, 0);
  return {
    days,
    to,
    from: addMs(to, -days * DAY_MS),
    previousFrom: addMs(to, -2 * days * DAY_MS),
  };
}
type Window = ReturnType<typeof businessWindow>;

/** Each choice of a closed list with its count, absent choices as zero. */
function tallyOf<Choice extends string>(
  choices: readonly Choice[],
  rows: readonly { readonly choice: string; readonly accounts: number }[],
) {
  return choices.map((choice) => ({
    choice,
    accounts: rows.find((row) => row.choice === choice)?.accounts ?? 0,
  }));
}

const zero = { current: 0, previous: 0 } as const;
const comparedRow = z.object({ current: z.number(), previous: z.number() });
const dataRow = z.object({ data: z.unknown() });
const tallyRows = z.array(
  z.object({ choice: z.string(), accounts: z.number() }),
);

/** An instant as the ISO text the contract carries; JSON would add an offset. */
const iso = (instant: SQL) =>
  sql`to_char(${instant} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const debateSeats = listedWords(seatKinds, ['side', 'speaker']);
const judgeSeat = listedWord(seatKinds, 'judge');
const human = listedWord(actorKinds, 'human');
const bot = listedWord(actorKinds, 'bot');
const pending = listedWord(betaAccessStates, 'pending');
const approved = listedWord(betaAccessStates, 'approved');
const ranked = listedWord(competitionTypes, 'ranked');
const casual = listedWord(competitionTypes, 'casual');
const endedLifecycles = listedWords(
  subscriptionLifecycles,
  subscriptionLifecycles.filter(isEndedSubscription),
);
const unpaid: SubscriptionSettlement['kind'] = 'unpaid';
/** Bought and paid at least once: Checkout completed and a first period settled. */
const everPaid = (subscription: SQL) =>
  sql`${subscription}.evidence->'settlement'->>'kind' <> ${unpaid}`;
const holding = listedWords(usageHoldingStates, usageHoldingStates);
const completed = lifecycleSql(roundStatus.completed);
const abandoned = lifecycleSql(roundStatus.abandoned);
/**
 * A Round `r` that reached a result. A Round the platform ended for lost
 * speech is stored completed with no outcome; it is counted as ended by the
 * platform, never as a result.
 */
const reachedResult = (r: SQL) =>
  sql`${r}.status = ${completed} and ${r}.platform_ending is null`;
/**
 * A started debate its debaters left before a result. A Round abandoned in
 * its opening never started, and one the platform ended is the platform's.
 */
const abandonedDebate = (r: SQL) =>
  sql`${r}.status = ${abandoned} and ${r}.platform_ending is null and ${r}.started_at is not null`;
const round = sql.raw('r');
/** A beta decision the owner made, not an invitation or a preapproval claim. */
const ownerDecision = (event: SQL) =>
  sql`${event}.principal like 'operator:%' and ${event}.from_state = ${pending}`;

/** The fragments every statement shares, bound to one window. */
function fragments(window: Window, mode: BillingMode) {
  const from = sql`${window.from}::timestamptz`;
  const to = sql`${window.to}::timestamptz`;
  const previousFrom = sql`${window.previousFrom}::timestamptz`;
  const current = (at: SQL) => sql`(${at} >= ${from} and ${at} < ${to})`;
  const previous = (at: SQL) =>
    sql`(${at} >= ${previousFrom} and ${at} < ${from})`;
  /** A count (or `measure`) in the window and in the one before it. */
  const compared = (
    at: SQL,
    where: SQL = sql`true`,
    measure: SQL = sql`count(*)`,
  ) => sql`json_build_object(
    'current', coalesce(${measure} filter (where ${current(at)} and ${where}), 0)::int,
    'previous', coalesce(${measure} filter (where ${previous(at)} and ${where}), 0)::int)`;
  /** A billing row's own mode column, against the deployment's. */
  const billedIn = (column: SQL) => sql`${column} = ${mode}`;
  /** A subscription billed in the deployment's mode, through its owner's one customer. */
  const subscribedIn = (subscription: SQL) => sql`exists (
    select 1 from billing_customers c where ${billedIn(sql`c.mode`)}
      and (c.user_id = ${subscription}.user_id or c.organization_id = ${subscription}.organization_id))`;
  return {
    from,
    to,
    previousFrom,
    current,
    previous,
    compared,
    billedIn,
    subscribedIn,
  };
}
type Fragments = ReturnType<typeof fragments>;

const one = async <Data extends z.ZodType>(
  tx: Tx,
  data: Data,
  statement: SQL,
): Promise<z.output<Data>> => {
  const [row] = await query(tx, dataRow, statement);
  const parsed = data.safeParse(row?.data);
  if (!parsed.success)
    throw createAppError(
      'INVARIANT',
      'An aggregate read returned a value its schema refuses',
    );
  return parsed.data;
};

const accountsRead = (tx: Tx, f: Fragments) =>
  one(
    tx,
    z.object({
      total: z.number(),
      signedUp: comparedRow,
      erased: comparedRow,
      onboarded: comparedRow,
    }),
    sql`select json_build_object(
      'total', count(*) filter (where deleted_at is null)::int,
      'signedUp', ${f.compared(sql`created_at`)},
      'erased', ${f.compared(sql`deleted_at`)},
      'onboarded', (select ${f.compared(sql`completed_at`)} from member_onboarding)
    ) as data from users`,
  );

const betaRead = (tx: Tx, f: Fragments) =>
  one(
    tx,
    z.object({
      pending: z.number(),
      oldestPendingAt: z.string().nullable(),
      approved: comparedRow,
      medianDecisionHours: z.number().nullable(),
    }),
    sql`select json_build_object(
      'pending', count(*) filter (where state = ${pending})::int,
      'oldestPendingAt', ${iso(sql`min(requested_at) filter (where state = ${pending})`)},
      'approved', (select ${f.compared(sql`e.created_at`, sql`e.to_state = ${approved}`)}
        from account_access_events e where ${ownerDecision(sql.raw('e'))}),
      'medianDecisionHours', (select (percentile_cont(0.5) within group (
          order by extract(epoch from e.created_at - b.requested_at) / 3600.0)
          filter (where ${f.current(sql`e.created_at`)}))::float8
        from account_access_events e
        join account_beta_access b on b.user_id = e.user_id
        where ${ownerDecision(sql.raw('e'))})
    ) as data from account_beta_access`,
  );

const activationRead = (tx: Tx, f: Fragments) =>
  one(
    tx,
    z.object({
      signedUp: z.number(),
      claimedUsername: z.number(),
      approved: z.number(),
      onboarded: z.number(),
      seated: z.number(),
      completedRound: z.number(),
      completedSecondRound: z.number(),
    }),
    sql`with cohort as (
      select id from users where ${f.current(sql`created_at`)}
    ), seats as (
      -- Distinct Rounds: a judge who leaves and returns holds two seat rows.
      select a.user_id, count(distinct r.id) as seated,
        count(distinct r.id) filter (where ${reachedResult(round)}) as completed
      from cohort c
      join actors a on a.user_id = c.id
      join round_participants rp on rp.actor_id = a.id
      join rounds r on r.id = rp.round_id
      group by a.user_id
    )
    select json_build_object(
      'signedUp', count(*)::int,
      'claimedUsername', count(b.user_id)::int,
      'approved', count(*) filter (where b.state = ${approved})::int,
      'onboarded', count(*) filter (where o.completed_at is not null)::int,
      'seated', count(*) filter (where s.seated > 0)::int,
      'completedRound', count(*) filter (where s.completed >= 1)::int,
      'completedSecondRound', count(*) filter (where s.completed >= 2)::int
    ) as data
    from cohort c
    left join account_beta_access b on b.user_id = c.id
    left join member_onboarding o on o.user_id = c.id
    left join seats s on s.user_id = c.id`,
  );

/** The invitation feature's own counts, for each window (ADR 0962 §10). */
const invitationsRead = async (tx: Tx, f: Fragments) => {
  const { current, previous } = await one(
    tx,
    z.object({
      current: memberInvitationCountsSchema,
      previous: memberInvitationCountsSchema,
    }),
    sql`select json_build_object(
      'current', ${memberInvitationCountsSql(f.current)},
      'previous', ${memberInvitationCountsSql(f.previous)}
    ) as data`,
  );
  const both = (measure: keyof typeof current) => ({
    current: current[measure],
    previous: previous[measure],
  });
  return {
    sent: both('sent'),
    accepted: both('accepted'),
    reachedFirstRound: both('reachedFirstRound'),
  };
};

const weeksRead = (tx: Tx, f: Fragments) =>
  query(
    tx,
    z.object({
      weekStart: z.string(),
      signups: z.number(),
      activeDebaters: z.number(),
      spectators: z.number(),
      roundsCompleted: z.number(),
      roundsAbandoned: z.number(),
    }),
    sql`select ${iso(sql`w.at`)} as "weekStart",
      (select count(*)::int from users u
        where u.created_at >= w.at and u.created_at < w.next) as "signups",
      (select count(distinct a.user_id)::int
        from rounds r
        join round_participants rp on rp.round_id = r.id
        join actors a on a.id = rp.actor_id
        where r.started_at >= w.at and r.started_at < w.next
          and a.kind = ${human} and rp.seat_kind in ${debateSeats}) as "activeDebaters",
      (select count(distinct h.user_id)::int from watch_history h
        where h.watched_at >= w.at and h.watched_at < w.next) as "spectators",
      (select count(*)::int from rounds r
        where ${reachedResult(round)}
          and r.completed_at >= w.at and r.completed_at < w.next) as "roundsCompleted",
      (select count(*)::int from rounds r
        where ${abandonedDebate(round)}
          and r.completed_at >= w.at and r.completed_at < w.next) as "roundsAbandoned"
    -- Weeks are stepped as UTC wall time, so no session time zone moves them.
    from generate_series(
      date_trunc('week', ${f.to} at time zone 'UTC') - make_interval(weeks => ${businessTrendWeeks - 1}),
      date_trunc('week', ${f.to} at time zone 'UTC'),
      interval '1 week') as utc(week)
    -- The week in progress ends at the read, as every other measure does.
    cross join lateral (select utc.week at time zone 'UTC' as at,
      least((utc.week + interval '1 week') at time zone 'UTC', ${f.to}) as next) w
    order by w.at`,
  );

const peopleRead = (tx: Tx, f: Fragments) =>
  one(
    tx,
    z.object({
      debaters: comparedRow,
      judges: comparedRow,
      firstRound: comparedRow,
      spectators: comparedRow,
      returning: z.object({
        previousDebaters: z.number(),
        returned: z.number(),
      }),
    }),
    sql`with seated as (
      select distinct a.user_id, rp.seat_kind = ${judgeSeat} as judge,
        r.started_at >= ${f.from} as current
      from rounds r
      join round_participants rp on rp.round_id = r.id
      join actors a on a.id = rp.actor_id
      where r.started_at >= ${f.previousFrom} and r.started_at < ${f.to}
        and a.kind = ${human}
        and (rp.seat_kind in ${debateSeats} or rp.seat_kind = ${judgeSeat})
    ), debaters as (
      select distinct user_id, current from seated where not judge
    ), judges as (
      select distinct user_id, current from seated where judge
    ), firsts as (
      select a.user_id, min(r.started_at) as first_at
      from round_participants rp
      join actors a on a.id = rp.actor_id
      join rounds r on r.id = rp.round_id
      where a.kind = ${human} and a.user_id is not null
      group by a.user_id
    )
    select json_build_object(
      'debaters', (select json_build_object(
        'current', count(*) filter (where current)::int,
        'previous', count(*) filter (where not current)::int) from debaters),
      'judges', (select json_build_object(
        'current', count(*) filter (where current)::int,
        'previous', count(*) filter (where not current)::int) from judges),
      'firstRound', (select ${f.compared(sql`first_at`)} from firsts),
      'spectators', (select json_build_object(
        'current', count(distinct user_id) filter (where ${f.current(sql`watched_at`)})::int,
        'previous', count(distinct user_id) filter (where ${f.previous(sql`watched_at`)})::int)
        from watch_history),
      'returning', (select json_build_object(
        'previousDebaters', count(*)::int,
        'returned', count(*) filter (where exists (
          select 1 from debaters again
          where again.current and again.user_id = before.user_id))::int)
        from debaters before where not before.current)
    ) as data`,
  );

const roundsRead = (tx: Tx, f: Fragments) =>
  one(
    tx,
    z.object({
      started: comparedRow,
      completed: comparedRow,
      abandoned: comparedRow,
      platformEnded: comparedRow,
      withBot: comparedRow,
      ranked: comparedRow,
      casual: comparedRow,
      medianMinutes: z.number().nullable(),
      incidents: comparedRow,
    }),
    sql`select json_build_object(
      'started', ${f.compared(sql`r.started_at`)},
      'completed', ${f.compared(sql`r.completed_at`, reachedResult(round))},
      'abandoned', ${f.compared(sql`r.completed_at`, abandonedDebate(round))},
      'platformEnded', ${f.compared(sql`r.completed_at`, sql`r.platform_ending is not null`)},
      'withBot', ${f.compared(
        sql`r.completed_at`,
        sql`${reachedResult(round)} and exists (
          select 1 from round_participants rp
          join actors a on a.id = rp.actor_id
          where rp.round_id = r.id and a.kind = ${bot})`,
      )},
      'ranked', ${f.compared(sql`r.completed_at`, sql`${reachedResult(round)} and r.competition_type = ${ranked}`)},
      'casual', ${f.compared(sql`r.completed_at`, sql`${reachedResult(round)} and r.competition_type = ${casual}`)},
      'medianMinutes', (percentile_cont(0.5) within group (
        order by extract(epoch from r.completed_at - r.started_at) / 60.0)
        filter (where ${f.current(sql`r.completed_at`)} and ${reachedResult(round)}))::float8,
      'incidents', (select ${f.compared(sql`detected_at`)} from round_incidents)
    ) as data from rounds r`,
  );

/** Only catalog formats are named: a custom format's name is its author's text. */
const formatsRead = (tx: Tx, f: Fragments) =>
  query(
    tx,
    z.object({ name: z.string(), completed: z.number() }),
    sql`select
      case when fm.catalog_role is null then 'Custom formats' else fm.name end as name,
      count(*)::int as completed
    from rounds r join formats fm on fm.id = r.format_id
    where ${reachedResult(round)} and ${f.current(sql`r.completed_at`)}
    group by 1 order by 2 desc, 1 limit 8`,
  );

const roomsRead = (tx: Tx, f: Fragments) =>
  one(
    tx,
    z.object({
      created: comparedRow,
      started: z.number(),
      closedUnstarted: z.number(),
    }),
    sql`with made as (
      select m.created_at, m.status, exists (
        select 1 from rounds r where r.room_id = m.id and r.started_at is not null
      ) as started
      from rooms m
    )
    select json_build_object(
      'created', ${f.compared(sql`created_at`)},
      'started', count(*) filter (where ${f.current(sql`created_at`)} and started)::int,
      'closedUnstarted', count(*) filter (where ${f.current(sql`created_at`)}
        and not started and status = ${lifecycleSql(roomStatus.closed)})::int
    ) as data from made`,
  );

const plan = z.object({
  active: z.number(),
  renewalOff: z.number(),
  pastDue: z.number(),
});
const revenueRead = (tx: Tx, f: Fragments) => {
  /**
   * `current` marks the owner's latest subscription, not a live one: a
   * cancelled subscription keeps the flag and its last paid settlement until
   * a new purchase replaces it. So a subscription counts only while its
   * lifecycle has not ended, and as paying while its paid period covers the
   * instant the overview is read or its renewal is due but not yet collected.
   */
  const live = (kind: SubscriptionSettlement['kind']) =>
    sql`s.current and s.evidence->'settlement'->>'kind' = ${kind}
      and s.evidence->>'lifecycle' not in ${endedLifecycles}`;
  /** A renewal Stripe has not yet tried to collect keeps paying (LAUNCH-4.11). */
  const paying = sql`((${live('paid')}
    and (s.evidence->'settlement'->'period'->>'startsAt')::timestamptz <= ${f.to}
    and (s.evidence->'settlement'->'period'->>'endsAt')::timestamptz > ${f.to})
    or ${live('renewal_due')})`;
  const planOf = (owner: SQL) => sql`
      'active', count(*) filter (where ${paying} and ${owner})::int,
      'renewalOff', count(*) filter (where ${paying} and ${owner} and s.renewal_off)::int,
      'pastDue', count(*) filter (where ${live('renewal_failed')} and ${owner})::int`;
  return one(
    tx,
    z.object({
      mrrMinor: z.number(),
      premium: plan,
      club: plan.extend({ seats: z.number() }),
      premiumStarted: comparedRow,
      clubStarted: comparedRow,
      checkoutsStarted: comparedRow,
      checkoutsCompleted: comparedRow,
      hostingPaid: comparedRow,
      hostingPaidMinor: comparedRow,
      refunds: comparedRow,
      refundedMinor: comparedRow,
    }),
    sql`select json_build_object(
      'mrrMinor', coalesce(sum(s.amount_minor * coalesce(s.seat_count, 1))
        filter (where ${paying}), 0)::int,
      'premium', json_build_object(${planOf(sql`s.user_id is not null`)}),
      'club', json_build_object(${planOf(sql`s.organization_id is not null`)},
        'seats', coalesce(sum(s.seat_count) filter (where ${paying}), 0)::int),
      'premiumStarted', ${f.compared(sql`s.created_at`, sql`${everPaid(sql.raw('s'))} and s.user_id is not null`)},
      'clubStarted', ${f.compared(sql`s.created_at`, sql`${everPaid(sql.raw('s'))} and s.organization_id is not null`)},
      'checkoutsStarted', (select ${f.compared(sql`admitted_at`)}
        from billing_purchases where ${f.billedIn(sql`mode`)}),
      'checkoutsCompleted', (select ${f.compared(sql`admitted_at`, sql`state->>'kind' = 'complete'`)}
        from billing_purchases where ${f.billedIn(sql`mode`)}),
      'hostingPaid', (select ${f.compared(sql`paid_at`, sql`state = 'paid'`)}
        from tournament_hosting_purchases where ${f.billedIn(sql`mode`)}),
      'hostingPaidMinor', (select ${f.compared(sql`paid_at`, sql`state = 'paid'`, sql`sum(amount)`)}
        from tournament_hosting_purchases where ${f.billedIn(sql`mode`)}),
      'refunds', (select ${f.compared(sql`admitted_at`, sql`state->>'status' = 'succeeded'`)}
        from billing_refund_actions where ${f.billedIn(sql`mode`)}),
      'refundedMinor', (select ${f.compared(sql`admitted_at`, sql`state->>'status' = 'succeeded'`, sql`sum(amount_minor)`)}
        from billing_refund_actions where ${f.billedIn(sql`mode`)})
    ) as data from billing_subscriptions s where ${f.subscribedIn(sql.raw('s'))}`,
  );
};

/**
 * The free trial (ADR 0941): each kind's uses that still count, the members
 * whose first use fell in the window, and of those the members who started a
 * paid Premium subscription after it.
 */
const freeTrialRead = (tx: Tx, f: Fragments) =>
  one(
    tx,
    z.object({
      usage: z
        .array(z.object({ kind: z.string(), used: comparedRow }))
        .nullable(),
      members: comparedRow,
      subscribed: comparedRow,
    }),
    sql`with trial as (
      select t.kind, t.reserved_at, a.user_id
      from usage_reservations t
      join actors a on a.id = t.actor_id
      where ${freeTrialUse(sql.raw('t'))}
    ), firsts as (
      select user_id, min(reserved_at) as first_at
      from trial where user_id is not null group by user_id
    )
    select json_build_object(
      'usage', (select json_agg(u) from (
        select kind, ${f.compared(sql`reserved_at`)} as used
        from trial group by kind) u),
      'members', (select ${f.compared(sql`first_at`)} from firsts),
      'subscribed', (select ${f.compared(
        sql`first_at`,
        sql`exists(select 1 from billing_subscriptions s
          where s.user_id = firsts.user_id and s.created_at >= firsts.first_at
            and ${everPaid(sql.raw('s'))} and ${f.subscribedIn(sql.raw('s'))})`,
      )} from firsts)
    ) as data`,
  );

const featuresRead = (tx: Tx, f: Fragments) =>
  one(
    tx,
    z.object({
      usage: z
        .array(z.object({ kind: z.string(), reservations: comparedRow }))
        .nullable(),
      recordingsReady: comparedRow,
      challengesAccepted: comparedRow,
      friendships: comparedRow,
      follows: comparedRow,
      reactions: comparedRow,
    }),
    sql`select json_build_object(
      'usage', (select json_agg(u) from (
        select kind, ${f.compared(sql`reserved_at`)} as reservations
        from usage_reservations
        where state->>'kind' in ${holding}
        group by kind) u),
      'recordingsReady', (select ${f.compared(sql`created_at`, sql`status = 'ready'`)} from recordings),
      -- Accepting a challenge opens its Room: that is when it was accepted.
      'challengesAccepted', (select ${f.compared(sql`m.created_at`)}
        from challenges c join rooms m on m.id = c.room_id),
      'friendships', (select ${f.compared(sql`accepted_at`)} from friendships),
      'follows', (select ${f.compared(sql`created_at`)} from debater_follows),
      'reactions', (select ${f.compared(sql`created_at`)} from audience_reactions)
    ) as data`,
  );

const demandRead = (tx: Tx, f: Fragments) =>
  one(
    tx,
    z.object({
      answered: z.number(),
      interests: tallyRows.nullable(),
      experience: tallyRows.nullable(),
      club: tallyRows.nullable(),
      topics: tallyRows.nullable(),
      leagueRequests: comparedRow,
      support: z
        .array(z.object({ topic: z.string(), messages: comparedRow }))
        .nullable(),
    }),
    sql`select json_build_object(
      -- Skipping onboarding stores a row with no answer; it is not an answer.
      'answered', (select count(*)::int from member_onboarding o
        where o.experience is not null or o.club is not null
          or exists (select 1 from member_interests i where i.user_id = o.user_id)
          or exists (select 1 from member_topics t where t.user_id = o.user_id)),
      'interests', (select json_agg(t) from (
        select interest as choice, count(*)::int as accounts
        from member_interests group by interest) t),
      'experience', (select json_agg(t) from (
        select experience as choice, count(*)::int as accounts
        from member_onboarding where experience is not null group by experience) t),
      'club', (select json_agg(t) from (
        select club as choice, count(*)::int as accounts
        from member_onboarding where club is not null group by club) t),
      'topics', (select json_agg(t) from (
        select topic as choice, count(*)::int as accounts
        from member_topics group by topic) t),
      'leagueRequests', (select ${f.compared(sql`created_at`)} from league_requests),
      'support', (select json_agg(t) from (
        select topic, ${f.compared(sql`created_at`)} as messages
        from support_messages group by topic) t)
    ) as data`,
  );

const trustRead = (tx: Tx, f: Fragments) =>
  one(
    tx,
    z.object({
      opened: comparedRow,
      closed: comparedRow,
      openNow: z.number(),
      oldestOpenAt: z.string().nullable(),
      medianCloseHours: z.number().nullable(),
      reasons: z
        .array(z.object({ reason: z.string(), reports: z.number() }))
        .nullable(),
    }),
    sql`select json_build_object(
      'opened', ${f.compared(sql`created_at`)},
      'closed', ${f.compared(sql`closed_at`)},
      'openNow', count(*) filter (where closed_at is null)::int,
      'oldestOpenAt', ${iso(sql`min(created_at) filter (where closed_at is null)`)},
      'medianCloseHours', (percentile_cont(0.5) within group (
        order by extract(epoch from closed_at - created_at) / 3600.0)
        filter (where ${f.current(sql`closed_at`)}))::float8,
      'reasons', (select json_agg(t) from (
        select reason, count(*)::int as reports from reports
        where ${f.current(sql`created_at`)} group by reason) t)
    ) as data from reports`,
  );

/**
 * The business overview (docs/operations/business-overview.md): one read-only snapshot, so every section
 * describes the same instant. Aggregates only; no statement selects a row's
 * identity or any member's text.
 */
export function businessOverviewOperations({
  database,
  eventSink,
}: {
  readonly database: TxSource;
  readonly eventSink?: DatabaseEventSink | undefined;
}) {
  return {
    readBusinessOverview: (input: {
      readonly now: string;
      readonly days: BusinessWindowDays;
      /** The deployment's Stripe mode: money is counted in it alone. */
      readonly billingMode: BillingMode;
    }): Promise<BusinessOverview> =>
      instrumented(eventSink, 'readBusinessOverview', () =>
        inTransaction(
          database,
          async (tx) => {
            const window = businessWindow(input.now, input.days);
            const f = fragments(window, input.billingMode);
            // One connection: the statements run in turn, on one snapshot.
            const accounts = await accountsRead(tx, f);
            const beta = await betaRead(tx, f);
            const activation = await activationRead(tx, f);
            const invitations = await invitationsRead(tx, f);
            const weeks = await weeksRead(tx, f);
            const people = await peopleRead(tx, f);
            const rounds = await roundsRead(tx, f);
            const formats = await formatsRead(tx, f);
            const rooms = await roomsRead(tx, f);
            const revenue = await revenueRead(tx, f);
            const freeTrial = await freeTrialRead(tx, f);
            const features = await featuresRead(tx, f);
            const demand = await demandRead(tx, f);
            const trust = await trustRead(tx, f);
            return businessOverviewSchema.parse({
              window,
              accounts,
              beta,
              activation,
              invitations,
              weeks,
              people,
              rounds: { ...rounds, formats, rooms },
              revenue,
              freeTrial: {
                ...freeTrial,
                usage: usageKinds.map((kind) => ({
                  kind,
                  used:
                    freeTrial.usage?.find((row) => row.kind === kind)?.used ??
                    zero,
                })),
              },
              features: {
                ...features,
                usage: usageKinds.map((kind) => ({
                  kind,
                  reservations:
                    features.usage?.find((row) => row.kind === kind)
                      ?.reservations ?? zero,
                })),
              },
              demand: {
                ...demand,
                interests: tallyOf(wantChoices, demand.interests ?? []),
                experience: tallyOf(experienceChoices, demand.experience ?? []),
                club: tallyOf(clubChoices, demand.club ?? []),
                topics: tallyOf(interestCategoryChoices, demand.topics ?? []),
                support: supportTopics.map((topic) => ({
                  topic,
                  messages:
                    demand.support?.find((row) => row.topic === topic)
                      ?.messages ?? zero,
                })),
              },
              trust: {
                ...trust,
                reasons: storedReportReasons.map((reason) => ({
                  reason,
                  reports:
                    trust.reasons?.find((row) => row.reason === reason)
                      ?.reports ?? 0,
                })),
              },
            } satisfies Record<keyof BusinessOverview, unknown>);
          },
          { isolationLevel: 'repeatable read', accessMode: 'read only' },
        ),
      ),
  };
}
