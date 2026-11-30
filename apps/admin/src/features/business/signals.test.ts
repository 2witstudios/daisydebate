import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import type { BusinessOverview } from '@daisy/protocol/business-overview';
import { quietBusinessOverview } from '@daisy/protocol/business-overview-testing';
import { busyBusinessOverview } from './overview.test-support';
import { businessSignals } from './signals';

setupRitewayBun();

const titles = (overview: BusinessOverview) =>
  businessSignals(overview).map(({ tone, title }) => [tone, title]);
const quiet = quietBusinessOverview;

describe('what the business overview says needs a decision', () => {
  test('a product nobody has used raises nothing', () => {
    assert({
      given: 'an overview of all zeros',
      should: 'raise no signal, so a quiet window never reads as a crisis',
      actual: businessSignals(quiet),
      expected: [],
    });
  });

  test('a busy beta lists what to act on first', () => {
    assert({
      given: 'a slow approval queue, lost Rounds, churn and healthy growth',
      should: 'put what waits on the owner first and what is going well last',
      actual: titles(busyBusinessOverview),
      expected: [
        ['act', '37 accounts waiting for beta approval'],
        ['act', '4 reports open'],
        ['act', '2 subscriptions past due'],
        ['act', 'The platform ended 2 Rounds'],
        ['watch', '21% of Rounds were abandoned'],
        [
          'watch',
          '56% of new accounts that finished onboarding are lost before taking a seat in a Round',
        ],
        ['watch', '40% of new Rooms closed without a Round'],
        ['watch', 'Only 41% of invited members reached a Round'],
        ['watch', '45% of checkouts were completed'],
        ['watch', '6 subscribers turned renewal off'],
        ['good', '54% of debaters came back'],
        ['good', '14% of trial members bought Premium'],
        ['good', 'Sign-ups up 43%'],
      ],
    });
  });

  test('the approval queue links to where it is cleared', () => {
    const fresh = businessSignals({
      ...quiet,
      beta: {
        ...quiet.beta,
        pending: 1,
        oldestPendingAt: '2026-11-29T06:00:00.000Z',
      },
    });
    assert({
      given: 'one account that has waited six hours',
      should: 'watch it, say how long, and link to the pending accounts',
      actual: fresh,
      expected: [
        {
          tone: 'watch',
          title: '1 account waiting for beta approval',
          detail:
            'The oldest has waited 6 h. Nobody waiting can reach a Round.',
          href: '/accounts?access=pending',
        },
      ],
    });
  });

  test('a rule stays silent below the cases it needs', () => {
    assert({
      given:
        'four Rounds of which three were abandoned, and four sign-ups of which none went further',
      should: 'raise nothing: too few cases to be a pattern',
      actual: businessSignals({
        ...quiet,
        rounds: {
          ...quiet.rounds,
          completed: { current: 1, previous: 0 },
          abandoned: { current: 3, previous: 0 },
        },
        activation: { ...quiet.activation, signedUp: 4 },
        accounts: {
          ...quiet.accounts,
          signedUp: { current: 4, previous: 1 },
        },
      }),
      expected: [],
    });
  });

  test('heavy abandonment and poor return are raised', () => {
    assert({
      given: 'four of ten Rounds abandoned and two of ten debaters returning',
      should: 'ask the owner to act on abandonment and watch the return rate',
      actual: titles({
        ...quiet,
        rounds: {
          ...quiet.rounds,
          completed: { current: 6, previous: 0 },
          abandoned: { current: 4, previous: 0 },
        },
        people: {
          ...quiet.people,
          returning: { previousDebaters: 10, returned: 2 },
        },
      }),
      expected: [
        ['act', '40% of Rounds were abandoned'],
        ['watch', 'Only 20% of debaters came back'],
      ],
    });
  });

  test('a week is too short to judge progress or return', () => {
    const week = { ...busyBusinessOverview.window, days: 7 as const };
    const raised = titles({ ...busyBusinessOverview, window: week }).map(
      ([, title]) => title,
    );
    assert({
      given: 'the busy beta read over seven days',
      should:
        'say nothing about the funnel, returning debaters, invitations or the trial',
      actual: raised.filter((title) =>
        /lost|came back|invit|trial/.test(title ?? ''),
      ),
      expected: [],
    });
  });

  test('invitations that are not taken up are raised', () => {
    assert({
      given:
        'twenty invitations of which three were accepted, and ten accepted of which two reached a Round',
      should: 'watch both, for different reasons',
      actual: [
        titles({
          ...quiet,
          invitations: {
            ...quiet.invitations,
            sent: { current: 20, previous: 0 },
            accepted: { current: 3, previous: 0 },
          },
        }),
        titles({
          ...quiet,
          invitations: {
            sent: { current: 12, previous: 0 },
            accepted: { current: 10, previous: 0 },
            reachedFirstRound: { current: 2, previous: 0 },
          },
        }),
      ],
      expected: [
        [['watch', 'Only 15% of invitations were accepted']],
        [
          ['watch', 'Only 20% of invited members reached a Round'],
          ['good', '83% of invitations were accepted'],
        ],
      ],
    });
  });

  test('a free trial nobody converts from is raised', () => {
    assert({
      given: 'twelve members who started the free trial and none who bought',
      should: 'watch the trial',
      actual: titles({
        ...quiet,
        freeTrial: {
          ...quiet.freeTrial,
          members: { current: 12, previous: 0 },
        },
      }),
      expected: [['watch', 'No trial member has bought Premium']],
    });
  });

  test('a fall in sign-ups is raised', () => {
    assert({
      given: 'sign-ups down from forty to twenty',
      should: 'watch the fall',
      actual: titles({
        ...quiet,
        accounts: {
          ...quiet.accounts,
          signedUp: { current: 20, previous: 40 },
        },
      }),
      expected: [['watch', 'Sign-ups down 50%']],
    });
  });
});
