import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { formatDefinitionSchema } from '@daisy/protocol/format';
import { formatSettingsSchema } from '@daisy/protocol/format-settings';
import { catalogFormats } from './catalog-formats';
import { casualTemplateIds } from './catalog-casual';

setupRitewayBun();

import { format, prepMs, schedule } from './catalog-formats.test-support';

describe('catalogFormats', () => {
  test('shape', () => {
    assert({
      given: 'every catalog entry',
      should:
        'parse as a format definition and as format settings, never a Room config (ISSUE-775)',
      actual: catalogFormats.every(
        (entry) =>
          formatDefinitionSchema.safeParse(entry.definition).success &&
          formatSettingsSchema.safeParse(entry.preset).success,
      ),
      expected: true,
    });
    assert({
      given: 'the catalog ids',
      should: 'be unique slugs',
      actual: new Set(catalogFormats.map((entry) => entry.id)).size,
      expected: catalogFormats.length,
    });
    assert({
      given: 'the standards',
      should: 'be exactly Freestyle, the one standard (ADR 0142)',
      actual: catalogFormats
        .filter((entry) => entry.role === 'standard')
        .map((entry) => [entry.id, entry.family]),
      expected: [['freestyle', null]],
    });
    assert({
      given: 'every league template',
      should: 'name a family, a league, a rules edition and a source',
      actual: catalogFormats
        .filter(
          (entry) =>
            entry.role === 'template' && !casualTemplateIds.includes(entry.id),
        )
        .every(
          (entry) =>
            entry.family !== null &&
            entry.leagues.length > 0 &&
            entry.rulesEdition !== null &&
            entry.sourceUrl?.startsWith('https://'),
        ),
      expected: true,
    });
  });

  test('Lincoln-Douglas', () => {
    assert({
      given: 'NSDA Lincoln-Douglas',
      should: 'run the NSDA 6-3-7-3-4-6-3 schedule with the opponent asking',
      actual: schedule('nsda-ld'),
      expected: [
        'AC A0 6',
        'CX1 N0 3',
        'NC N0 7',
        'CX2 A0 3',
        '1AR A0 4',
        'NR N0 6',
        '2AR A0 3',
      ],
    });
    assert({
      given: 'NCFCA and Stoa Lincoln-Douglas',
      should:
        'keep the NSDA speeches but differ in prep: 3 min, never before cross-ex, against a 4 min budget',
      actual: ['ncfca-ld', 'stoa-ld'].map((id) => ({
        same: schedule(id).join() === schedule('nsda-ld').join(),
        prepMs: prepMs(id),
        before: format(id).definition.configurable.inRoundPrep?.spendableBefore,
      })),
      expected: [
        { same: true, prepMs: 180_000, before: ['speech'] },
        { same: true, prepMs: 240_000, before: ['speech', 'cross_ex'] },
      ],
    });
  });

  test('team policy', () => {
    assert({
      given: 'NSDA Policy',
      should:
        'seat two a side, give each debater a constructive and a rebuttal, and have 2N, 1A, 1N, 2A ask',
      actual: schedule('nsda-policy'),
      expected: [
        '1AC A0 8',
        'CX1 N1 3',
        '1NC N0 8',
        'CX2 A0 3',
        '2AC A1 8',
        'CX3 N0 3',
        '2NC N1 8',
        'CX4 A1 3',
        '1NR N0 5',
        '1AR A0 5',
        '2NR N1 5',
        '2AR A1 5',
      ],
    });
    assert({
      given: 'the team policy templates',
      should:
        'carry 2v2 seats and each league’s prep (NSDA 8, NDT 10, NCFCA 5 not before cross-ex)',
      actual: ['nsda-policy', 'college-policy', 'ncfca-tp'].map((id) => ({
        seats: format(id).definition.seats,
        prepMs: prepMs(id),
        before: format(id).definition.configurable.inRoundPrep?.spendableBefore,
      })),
      expected: [
        {
          seats: {
            sides: { affirmative: 2, negative: 2 },
            speakers: 0,
            judges: 1,
            moderators: 0,
          },
          prepMs: 480_000,
          before: ['speech', 'cross_ex'],
        },
        {
          seats: {
            sides: { affirmative: 2, negative: 2 },
            speakers: 0,
            judges: 1,
            moderators: 0,
          },
          prepMs: 600_000,
          before: ['speech', 'cross_ex'],
        },
        {
          seats: {
            sides: { affirmative: 2, negative: 2 },
            speakers: 0,
            judges: 1,
            moderators: 0,
          },
          prepMs: 300_000,
          before: ['speech'],
        },
      ],
    });
    assert({
      given: 'College Policy',
      should: 'run the NDT 9-3-6 schedule',
      actual: schedule('college-policy').map((row) => row.split(' ')[2]),
      expected: ['9', '3', '9', '3', '9', '3', '9', '3', '6', '6', '6', '6'],
    });
  });

  test('Public Forum and Big Questions', () => {
    assert({
      given: 'Public Forum',
      should: 'run 4-4-3-4-4-3-3-3-3-2-2 and 3 min of prep a team',
      actual: {
        schedule: schedule('nsda-pf'),
        prep: format('nsda-pf').preset.inRoundPrep,
      },
      expected: {
        schedule: [
          'AC1 A0 4',
          'NC1 N0 4',
          'CF1 A0 3',
          'AR A1 4',
          'NR N1 4',
          'CF2 A1 3',
          'AS A0 3',
          'NS N0 3',
          'GCF A0 3',
          'AFF A1 2',
          'NFF N1 2',
        ],
        prep: { enabled: true, budgetMsPerSide: 180_000 },
      },
    });
    assert({
      given: 'Big Questions',
      should: 'run one-on-one with two shared 3 min question segments',
      actual: {
        seats: format('nsda-bq').definition.seats,
        questions: format('nsda-bq')
          .definition.segments.filter((s) => s.type === 'cross_ex')
          .map((s) => s.defaultDurationMs),
      },
      expected: {
        seats: {
          sides: { affirmative: 1, negative: 1 },
          speakers: 0,
          judges: 1,
          moderators: 0,
        },
        questions: [180_000, 180_000],
      },
    });
  });

  test('pre-round prep', () => {
    assert({
      given: 'every catalog preset without a draw',
      should:
        'leave pre-round prep off: these resolutions are known in advance',
      actual: catalogFormats
        .filter((entry) => !entry.preset.resolutionDraw.enabled)
        .every((entry) => !entry.preset.preRoundPrep.enabled),
      expected: true,
    });
  });

  test("Daisy's casual templates (TAB-6.18)", () => {
    const shape = (id: string) => {
      const { definition, family, leagues } = format(id);
      return {
        family,
        leagues,
        sides: definition.sides.map((side) => side.key),
        seats: definition.seats,
        outcome: definition.outcome,
        speak: definition.segments.map(
          (segment) => `${segment.type}:${segment.speak.rights}`,
        ),
      };
    };
    assert({
      given: 'the six casual templates',
      should:
        'seat a three-judge panel, four teams, six speakers, an open pair, four teams of two and two counsel a side, each a casual template of no league',
      actual: casualTemplateIds.map(shape),
      expected: [
        {
          family: 'other',
          leagues: [],
          sides: ['affirmative', 'negative'],
          seats: {
            sides: { affirmative: 1, negative: 1 },
            speakers: 0,
            judges: 3,
            moderators: 0,
          },
          outcome: { kind: 'winner' },
          speak: Array(4).fill('speech:one'),
        },
        {
          family: 'other',
          leagues: [],
          sides: [
            'opening_government',
            'opening_opposition',
            'closing_government',
            'closing_opposition',
          ],
          seats: {
            sides: {
              opening_government: 1,
              opening_opposition: 1,
              closing_government: 1,
              closing_opposition: 1,
            },
            speakers: 0,
            judges: 1,
            moderators: 0,
          },
          outcome: { kind: 'ranking', of: 'sides' },
          speak: Array(4).fill('speech:one'),
        },
        {
          family: 'other',
          leagues: [],
          sides: [],
          seats: { sides: {}, speakers: 6, judges: 1, moderators: 0 },
          outcome: { kind: 'ranking', of: 'speakers' },
          speak: Array(6).fill('speech:one'),
        },
        {
          family: 'other',
          leagues: [],
          sides: [],
          seats: { sides: {}, speakers: 2, judges: 0, moderators: 0 },
          outcome: { kind: 'none' },
          speak: ['open:all'],
        },
        {
          family: 'other',
          leagues: [],
          sides: [
            'opening_government',
            'opening_opposition',
            'closing_government',
            'closing_opposition',
          ],
          seats: {
            sides: {
              opening_government: 2,
              opening_opposition: 2,
              closing_government: 2,
              closing_opposition: 2,
            },
            speakers: 0,
            judges: 1,
            moderators: 0,
          },
          outcome: { kind: 'ranking', of: 'sides' },
          speak: Array(8).fill('speech:one'),
        },
        {
          family: 'other',
          leagues: [],
          sides: ['appellant', 'respondent'],
          seats: {
            sides: { appellant: 2, respondent: 2 },
            speakers: 0,
            judges: 1,
            moderators: 0,
          },
          outcome: { kind: 'winner' },
          speak: Array(5).fill('speech:one'),
        },
      ],
    });
  });

  test('British Parliamentary and the moot court offer their interjections (INTJ-13)', () => {
    const offered = (id: string) => {
      const { definition, preset } = format(id);
      return {
        benches: [...new Set(definition.sides.map((side) => side.bench))],
        offers: definition.configurable.interaction.interjections.map(
          (offer) => [offer.kind, offer.from, offer.grant, offer.clock],
        ),
        taken: preset.interjections.map((setting) => setting.enabled),
        minutes: definition.segments.map(
          (segment) => segment.defaultDurationMs / 60_000,
        ),
        fixed: Object.entries(
          definition.configurable.timing.segmentDurationMs,
        ).flatMap(([key, bound]) => (bound.min === bound.max ? [key] : [])),
      };
    };
    assert({
      given: 'the two templates and the catalog’s ids',
      should:
        'take points from the other bench in eight 7:00 speeches, take the bench’s questions at once with the clock running and a fixed 3:00 rebuttal, and ship no WSDC template',
      actual: {
        bp: offered('british-parliamentary'),
        moot: offered('moot-court'),
        wsdc: catalogFormats.some((one) =>
          /wsdc|world schools/i.test(one.id + one.name),
        ),
      },
      expected: {
        bp: {
          benches: ['government', 'opposition'],
          offers: [['poi', 'other-bench', 'speaker', 'runs']],
          taken: [true],
          minutes: Array(8).fill(7),
          fixed: [],
        },
        moot: {
          benches: [undefined],
          offers: [['bench', 'judges', 'auto', 'runs']],
          taken: [true],
          minutes: [10, 10, 10, 10, 3],
          fixed: ['AR'],
        },
        wsdc: false,
      },
    });
  });
});
