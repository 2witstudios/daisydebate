import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { quietBusinessOverview } from '@daisy/protocol/business-overview-testing';
import { busyBusinessOverview } from './overview.test-support';
import {
  businessHref,
  businessQuery,
  changeOf,
  countText,
  durationText,
  funnelOf,
  moneyText,
  shareText,
  steepestDrop,
  weekText,
  whenText,
} from './view';

setupRitewayBun();

describe('the Business page URL state', () => {
  test('keeps a listed window and drops anything else', () => {
    assert({
      given: 'a listed window, an unlisted one, text and nothing',
      should: 'read the listed window and default the rest to 28 days',
      actual: [{ days: '90' }, { days: '29' }, { days: 'all' }, {}].map(
        (params) => businessQuery(params).days,
      ),
      expected: [90, 28, 28, 28],
    });
    assert({
      given: 'a window',
      should: 'link to it',
      actual: businessHref(7),
      expected: '/business?days=7',
    });
  });
});

describe('how the Business page words a number', () => {
  test('counts, money, shares, durations and dates', () => {
    assert({
      given: 'a count over a thousand, whole and fractional dollars',
      should: 'group thousands and show cents only when there are some',
      actual: [
        countText(1284),
        moneyText(61200),
        moneyText(123456),
        moneyText(1250),
      ],
      expected: ['1,284', '$612', '$1,234.56', '$12.50'],
    });
    assert({
      given: 'a part of a whole, and a part of nothing',
      should: 'show a whole percent, or a dash when there is no whole',
      actual: [shareText(38, 71), shareText(0, 0)],
      expected: ['54%', '—'],
    });
    assert({
      given: 'half an hour, a day and a half, six days and no measure',
      should: 'use the largest unit that reads plainly',
      actual: [0.5, 36, 144, null].map(durationText),
      expected: ['30 min', '36 h', '6 d', '—'],
    });
    assert({
      given: 'an instant and a week start',
      should: 'read as a UTC minute and a short date',
      actual: [
        whenText('2026-11-29T21:54:23.377Z'),
        weekText('2026-11-23T00:00:00.000Z'),
      ],
      expected: ['2026-11-29 21:54', 'Nov 23'],
    });
  });

  test('a change says its direction, size and whether it is welcome', () => {
    assert({
      given: 'a rise from a base large enough for a percentage',
      should: 'be a welcome percentage',
      actual: changeOf({ current: 212, previous: 148 }),
      expected: { direction: 'up', text: '+43%', tone: 'good' },
    });
    assert({
      given: 'a rise in a measure that is better when it falls',
      should: 'be unwelcome',
      actual: changeOf({ current: 27, previous: 11 }, 'down'),
      expected: { direction: 'up', text: '+145%', tone: 'bad' },
    });
    assert({
      given: 'a fall from a base under five',
      should: 'be a plain difference, since a percentage would be noise',
      actual: changeOf({ current: 1, previous: 4 }),
      expected: { direction: 'down', text: '−3', tone: 'bad' },
    });
    assert({
      given: 'a first appearance, no movement, and a neutral measure',
      should: 'say new, no change, and take no side',
      actual: [
        changeOf({ current: 2, previous: 0 }).text,
        changeOf({ current: 5, previous: 5 }),
        changeOf({ current: 60, previous: 42 }, 'neither').tone,
      ],
      expected: [
        'new',
        { direction: 'flat', text: 'no change', tone: 'neutral' },
        'neutral',
      ],
    });
  });
});

describe('the activation funnel', () => {
  test('measures each step against the cohort and the step before', () => {
    const steps = funnelOf(busyBusinessOverview.activation);
    assert({
      given: 'a cohort of 212 of whom 58 took a seat after 131 onboarded',
      should: 'give that step its share of the cohort and its loss',
      actual: steps.find((step) => step.key === 'seated'),
      expected: {
        key: 'seated',
        label: 'Took a seat in a Round',
        accounts: 58,
        ofCohort: 27,
        lost: 73,
      },
    });
    assert({
      given: 'that funnel',
      should: 'name the step that lost the most and the one before it',
      actual: [steepestDrop(steps)?.step.key, steepestDrop(steps)?.before.key],
      expected: ['seated', 'onboarded'],
    });
  });

  test('an empty cohort has no shares and no drop', () => {
    const steps = funnelOf(quietBusinessOverview.activation);
    assert({
      given: 'a window in which nobody signed up',
      should: 'leave every share unknown and name no drop',
      actual: [steps.map((step) => step.ofCohort), steepestDrop(steps)],
      expected: [steps.map(() => null), null],
    });
  });
});
