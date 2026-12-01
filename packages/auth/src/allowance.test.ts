import { assert, setupRitewayBun, test } from 'riteway/bun';
import { entitlementKinds } from '@daisy/protocol/entitlements';
import type {
  AllowanceFacts,
  AllowanceRequest,
  UsageSource,
} from '@daisy/protocol/billing';
import { admitAllowance } from './allowance';
import { input } from './channel.test-support';

setupRitewayBun();

const now = '2026-11-05T00:00:00.000Z';
const period = {
  subscriptionId: 'sub_A',
  startsAt: '2026-11-02T12:00:00.000Z',
  endsAt: '2026-12-02T12:00:00.000Z',
};
const source: UsageSource = { kind: 'subscription', ...period };
const free: UsageSource = { kind: 'lifetime' };
const beta: UsageSource = {
  kind: 'beta',
  startsAt: '2026-11-01T00:00:00.000Z',
  endsAt: '2026-12-01T00:00:00.000Z',
};
const facts: AllowanceFacts = {
  billing: null,
  grants: [],
  usage: [],
  today: null,
};
const policy = { now, betaGrantsPremium: false };
const bot: AllowanceRequest = {
  kind: 'bot_debate',
  roundId: 'round_A',
  withJudge: false,
};
const paid: AllowanceFacts = {
  ...facts,
  billing: {
    lifecycle: 'active',
    settlement: { kind: 'paid', period, invoiceId: 'in_paid' },
  },
  grants: entitlementKinds.map((entitlement) => ({
    entitlement,
    source: 'subscription',
    startsAt: period.startsAt,
    expiresAt: period.endsAt,
  })),
};
const decide = (
  state: AllowanceFacts,
  request: AllowanceRequest = bot,
  time = now,
) =>
  admitAllowance(input.context.account!, state, request, {
    ...policy,
    now: time,
  });

test('free allowance never bypasses current participant admission or account revocation', () => {
  const account = input.context.account!;
  const accounts = [
    null,
    { ...account, member: false },
    { ...account, erased: true },
    { ...account, restricted: true },
    { ...account, beta: { state: 'pending' as const, revision: 1 } },
    { ...account, beta: { state: 'revoked' as const, revision: 2 } },
    { ...account, ageBand: null },
    { ...account, ageBand: 'under-13' as const },
    account,
  ];
  assert({
    given:
      'missing, closed, suspended, unapproved and under-age accounts with unused lifetime allowance',
    should:
      'admit only the currently eligible participant, independent of whether beta benefits are retired',
    actual: accounts.map(
      (subject) => admitAllowance(subject, facts, bot, policy).kind,
    ),
    expected: [
      'refuse',
      'refuse',
      'refuse',
      'refuse',
      'refuse',
      'refuse',
      'refuse',
      'refuse',
      'admit',
    ],
  });
});

test('free allowances never reset at a month edge', () => {
  const spent = {
    ...facts,
    usage: [{ kind: 'ai_round' as const, source: free, spent: 1 }],
  };
  assert({
    given:
      'an unused lifetime bot allowance, then its counted use across two months',
    should: 'admit once and refuse both later dates without a monthly reset',
    actual: [
      decide(facts),
      decide(spent),
      decide(spent, bot, '2026-12-05T00:00:00.000Z'),
    ],
    expected: [
      {
        kind: 'admit',
        reservations: [{ kind: 'ai_round', source: free }],
      },
      { kind: 'refuse', reason: 'free-limit-reached' },
      { kind: 'refuse', reason: 'free-limit-reached' },
    ],
  });
});

test('Premium bot Rounds have no period quantity, only the per-day abuse ceiling', () => {
  const day = { startsAt: '2026-11-05T00:00:00.000Z' };
  const usedToday = (spent: number): AllowanceFacts => ({
    ...paid,
    usage: [{ kind: 'ai_round', source, spent: 400 }],
    today: { ...day, usage: [{ kind: 'ai_round', spent }] },
  });
  assert({
    given:
      'hundreds of bot Rounds this period, then 11 and 12 today, then 12 counted on yesterday',
    should:
      'admit until the ceiling of 12 a day, refuse at it, and start afresh the next UTC day',
    actual: [
      decide(usedToday(11)),
      decide(usedToday(12)),
      decide(usedToday(12), bot, '2026-11-06T00:00:00.000Z'),
    ],
    expected: [
      { kind: 'admit', reservations: [{ kind: 'ai_round', source }] },
      { kind: 'refuse', reason: 'abuse-ceiling' },
      { kind: 'admit', reservations: [{ kind: 'ai_round', source }] },
    ],
  });
});

test('beta retirement changes the selected source without erasing prior use', () => {
  const enabled = { ...policy, betaGrantsPremium: true };
  const state: AllowanceFacts = {
    ...facts,
    grants: [{ entitlement: 'ai_rounds', source: 'beta' }],
    usage: [{ kind: 'ai_round', source: free, spent: 1 }],
  };
  assert({
    given: 'a used free allowance and a beta grant enabled then retired',
    should:
      'use the beta month while enabled and preserve lifetime exhaustion after retirement',
    actual: [
      admitAllowance(input.context.account!, state, bot, enabled),
      decide(state),
    ],
    expected: [
      {
        kind: 'admit',
        reservations: [{ kind: 'ai_round', source: beta }],
      },
      { kind: 'refuse', reason: 'free-limit-reached' },
    ],
  });
});

test('grace blocks new bots and source fallback while other valid Premium capabilities remain', () => {
  const grace: AllowanceFacts = {
    ...paid,
    billing: {
      lifecycle: 'past_due',
      settlement: {
        kind: 'renewal_failed',
        invoiceId: 'in_failed',
        period: {
          ...period,
          startsAt: period.endsAt,
          endsAt: '2027-01-02T12:00:00.000Z',
        },
        previous: { invoiceId: 'in_paid', period },
      },
    },
    grants: paid.grants.map((grant) => ({
      ...grant,
      startsAt: period.endsAt,
      expiresAt: '2026-12-09T12:00:00.000Z',
    })),
  };
  assert({
    given:
      'renewal grace and then its exact expiration with untouched free allowances',
    should:
      'deny new bots during grace, allow included judging, and restore ordinary unused free eligibility only after grace ends',
    actual: [
      decide(grace, bot, period.endsAt),
      decide(
        grace,
        { kind: 'casual_judge', roundId: 'human_round' },
        period.endsAt,
      ),
      decide(grace, bot, '2026-12-09T12:00:00.000Z'),
    ],
    expected: [
      { kind: 'refuse', reason: 'renewal-grace' },
      {
        kind: 'admit',
        reservations: [{ kind: 'casual_ai_judge', source }],
      },
      {
        kind: 'admit',
        reservations: [{ kind: 'ai_round', source: free }],
      },
    ],
  });
});

test('the free trial judges one casual Round, with or without a bot (DEC-515)', () => {
  const bundle = { ...bot, withJudge: true };
  const judge = { kind: 'casual_judge', roundId: 'human_round' } as const;
  const spent = (kind: 'ai_round' | 'casual_ai_judge'): AllowanceFacts => ({
    ...facts,
    usage: [{ kind, source: free, spent: 1 }],
  });
  assert({
    given:
      'a free account judging a human Round, the same after its free judge is spent, and after only its free bot Round is spent',
    should:
      'admit the one free AI judge on any casual Round, then refuse it, whatever the bot trial',
    actual: [
      decide(facts, judge),
      decide(spent('casual_ai_judge'), judge),
      decide(spent('ai_round'), judge),
    ],
    expected: [
      {
        kind: 'admit',
        reservations: [{ kind: 'casual_ai_judge', source: free }],
      },
      { kind: 'refuse', reason: 'free-limit-reached' },
      {
        kind: 'admit',
        reservations: [{ kind: 'casual_ai_judge', source: free }],
      },
    ],
  });
  assert({
    given:
      'an unused bot-and-judge bundle, and the bundle after the judge is spent',
    should: 'admit both together or neither',
    actual: [decide(facts, bundle), decide(spent('casual_ai_judge'), bundle)],
    expected: [
      {
        kind: 'admit',
        reservations: [
          { kind: 'ai_round', source: free },
          { kind: 'casual_ai_judge', source: free },
        ],
      },
      { kind: 'refuse', reason: 'free-limit-reached' },
    ],
  });
});

test('paid analysis and casual judging are included without a monthly quantity cap', () => {
  assert({
    given: 'many already counted paid requests',
    should:
      'retain included access while feature capacity and request identity are checked separately',
    actual: (['round_analysis', 'casual_judge'] as const).map((kind) =>
      decide(
        {
          ...paid,
          usage: [
            { kind: 'round_analysis', source, spent: 99 },
            { kind: 'casual_ai_judge', source, spent: 99 },
          ],
        },
        { kind, roundId: 'round_A' },
      ),
    ),
    expected: [
      {
        kind: 'admit',
        reservations: [{ kind: 'round_analysis', source }],
      },
      {
        kind: 'admit',
        reservations: [{ kind: 'casual_ai_judge', source }],
      },
    ],
  });
});

test('a beta bot Round carries the free trial judge, each from its own source', () => {
  const enabled = { ...policy, betaGrantsPremium: true };
  const state: AllowanceFacts = {
    ...facts,
    grants: [{ entitlement: 'ai_rounds', source: 'beta' }],
  };
  const bundle = { ...bot, withJudge: true };
  assert({
    given:
      'a beta grant for bot Rounds only, choosing a bot Round with its AI judge, then the same after the trial judge is spent',
    should:
      'admit the bot from the beta month and the judge from the free trial, then refuse the bundle whole',
    actual: [
      admitAllowance(input.context.account!, state, bundle, enabled),
      admitAllowance(
        input.context.account!,
        {
          ...state,
          usage: [{ kind: 'casual_ai_judge', source: free, spent: 1 }],
        },
        bundle,
        enabled,
      ),
    ],
    expected: [
      {
        kind: 'admit',
        reservations: [
          { kind: 'ai_round', source: beta },
          { kind: 'casual_ai_judge', source: free },
        ],
      },
      { kind: 'refuse', reason: 'free-limit-reached' },
    ],
  });
});

test('a refunded free judge is the trial again', () => {
  const refunded: AllowanceFacts = {
    ...facts,
    usage: [{ kind: 'casual_ai_judge', source: free, spent: 0 }],
  };
  assert({
    given: 'a free judge whose dispatched job failed and was refunded',
    should: 'admit the free AI judge on the next casual Round',
    actual: decide(refunded, {
      kind: 'casual_judge',
      roundId: 'round_replacement',
    }),
    expected: {
      kind: 'admit',
      reservations: [{ kind: 'casual_ai_judge', source: free }],
    },
  });
});

test('allowance never substitutes for live account authority or valid policy facts', () => {
  assert({
    given: 'erased/absent/nonmember accounts or malformed time/count/cap',
    should: 'refuse before producing reservations',
    actual: [
      admitAllowance(
        { ...input.context.account!, erased: true },
        paid,
        bot,
        policy,
      ),
      admitAllowance(null, paid, bot, policy),
      admitAllowance(
        { ...input.context.account!, member: false },
        paid,
        bot,
        policy,
      ),
      decide(paid, bot, 'invalid'),
      decide({ ...paid, usage: [{ kind: 'ai_round', source, spent: -1 }] }),
      decide({
        ...paid,
        today: { startsAt: now, usage: [{ kind: 'ai_round', spent: 1.5 }] },
      }),
    ],
    expected: [
      ...Array.from({ length: 3 }, () => ({
        kind: 'refuse',
        reason: 'not-eligible',
      })),
      ...Array.from({ length: 3 }, () => ({
        kind: 'refuse',
        reason: 'invalid-facts',
      })),
    ],
  });
});

test('a new-Round preview quotes the free trial like any Round', () => {
  assert({
    given:
      'a null preview identity for a bundle, a bot alone and a judge alone',
    should: 'quote each from the unspent free trial',
    actual: [
      decide(facts, { kind: 'bot_debate', roundId: null, withJudge: true })
        .kind,
      decide(facts, { kind: 'bot_debate', roundId: null, withJudge: false })
        .kind,
      decide(facts, { kind: 'casual_judge', roundId: null }).kind,
    ],
    expected: ['admit', 'admit', 'admit'],
  });
});

test('a club seat is Premium, attributed to the paying club (ADR 0148)', () => {
  const organizationId = 'o00000000000000000000001';
  const seatSource: UsageSource = {
    kind: 'organization_seat',
    organizationId,
    startsAt: period.startsAt,
    endsAt: period.endsAt,
  };
  const seated: AllowanceFacts = {
    ...facts,
    grants: entitlementKinds.map((entitlement) => ({
      entitlement,
      source: 'organization_seat',
      organizationId,
      startsAt: period.startsAt,
      expiresAt: period.endsAt,
    })),
    // Spent lifetime use would refuse a free account.
    usage: [{ kind: 'ai_round', source: free, spent: 1 }],
  };
  assert({
    given:
      'a member whose club pays for a seat and who already spent the free bot Round',
    should: 'admit the bot Round as Premium, attributed to the club seat',
    actual: decide(seated),
    expected: {
      kind: 'admit',
      reservations: [{ kind: 'ai_round', source: seatSource }],
    },
  });
  assert({
    given: 'the same seat after the club plan period ends',
    should: 'fall back to the free tier, which is spent',
    actual: decide(seated, bot, period.endsAt),
    expected: { kind: 'refuse', reason: 'free-limit-reached' },
  });
  assert({
    given: 'a member paying for Premium themselves who also holds a seat',
    should: 'attribute use to their own subscription first',
    actual: decide({ ...paid, grants: [...paid.grants, ...seated.grants] }),
    expected: { kind: 'admit', reservations: [{ kind: 'ai_round', source }] },
  });
});
