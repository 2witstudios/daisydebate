import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  formatDefinitionSchema,
  roundRulesSchema,
  type FormatDefinition,
} from './format';
import {
  fixtureRules,
  oneOnOneFormatFixture,
} from './format-fixtures.test-support';
import {
  defaultOfferOf,
  defaultSettingFor,
  interjectionDefaults,
  interjectionPolicyOf,
  type InterjectionPolicy,
} from './interjection';
import { fourTeams, sideSeat } from './seats';

setupRitewayBun();

/** The issues a parse raises, as dotted paths. */
const issuesOf = (result: {
  readonly success: boolean;
  readonly error?: { readonly issues: readonly { path: PropertyKey[] }[] };
}) =>
  result.success
    ? []
    : (result.error?.issues ?? []).map((issue) => issue.path.join('.'));

const withPolicies = (
  policies: readonly InterjectionPolicy[],
  patch: Partial<ReturnType<typeof fixtureRules>> = {},
) => {
  const rules = { ...fixtureRules(oneOnOneFormatFixture), ...patch };
  return {
    ...rules,
    interaction: { ...rules.interaction, interjections: policies },
  };
};

describe('interjection policies in the rules (INTJ-1)', () => {
  test('a point at the defaults', () => {
    assert({
      given: 'one-on-one rules carrying a point of information at the defaults',
      should: 'parse',
      actual: issuesOf(
        roundRulesSchema.safeParse(withPolicies([interjectionDefaults.poi])),
      ),
      expected: [],
    });
  });

  test('one policy per kind', () => {
    assert({
      given: 'two point-of-information policies',
      should: 'refuse the list',
      actual: issuesOf(
        roundRulesSchema.safeParse(
          withPolicies([interjectionDefaults.poi, interjectionDefaults.poi]),
        ),
      ),
      expected: ['interaction.interjections'],
    });
  });

  test('timings outside Daisy’s bounds for the kind', () => {
    assert({
      given: 'a point of 45 seconds and a bench protecting its start',
      should: 'refuse each timing at its field',
      actual: [
        issuesOf(
          roundRulesSchema.safeParse(
            withPolicies([
              { ...interjectionDefaults.poi, maxDurationMs: 45_000 },
            ]),
          ),
        ),
        issuesOf(
          roundRulesSchema.safeParse(
            withPolicies(
              [{ ...interjectionDefaults.bench, protectedStartMs: 10_000 }],
              { seats: { ...oneOnOneFormatFixture.seats, judges: 1 } },
            ),
          ),
        ),
      ],
      expected: [
        ['interaction.interjections.0.maxDurationMs'],
        ['interaction.interjections.0.protectedStartMs'],
      ],
    });
  });

  test('who asks fits the kind and the seats (DEC-522)', () => {
    const noJudges = { seats: { ...oneOnOneFormatFixture.seats, judges: 0 } };
    assert({
      given:
        'a point asked by judges, a bench in a format with no judge, and a hand with no moderator',
      should: 'refuse each',
      actual: [
        issuesOf(
          roundRulesSchema.safeParse(
            withPolicies([{ ...interjectionDefaults.poi, from: 'judges' }]),
          ),
        ),
        issuesOf(
          roundRulesSchema.safeParse(
            withPolicies([interjectionDefaults.bench], noJudges),
          ),
        ),
        issuesOf(
          roundRulesSchema.safeParse(withPolicies([interjectionDefaults.hand])),
        ),
      ],
      expected: [
        ['interaction.interjections.0.from'],
        ['interaction.interjections.0.from'],
        ['interaction.interjections.0.grant'],
      ],
    });
  });

  test('only a bench stops the clock (DEC-523)', () => {
    assert({
      given: 'a point that stops the clock, and a bench that does',
      should: 'refuse the point and accept the bench',
      actual: [
        issuesOf(
          roundRulesSchema.safeParse(
            withPolicies([{ ...interjectionDefaults.poi, clock: 'stops' }]),
          ),
        ),
        issuesOf(
          roundRulesSchema.safeParse(
            withPolicies([{ ...interjectionDefaults.bench, clock: 'stops' }]),
          ),
        ),
      ],
      expected: [['interaction.interjections.0.clock'], []],
    });
  });

  test('a lapse exactly where someone answers', () => {
    assert({
      given: 'a bench granted at once that lapses, and a point that never does',
      should: 'refuse both lapses',
      actual: [
        issuesOf(
          roundRulesSchema.safeParse(
            withPolicies([
              { ...interjectionDefaults.bench, requestLapseMs: 10_000 },
            ]),
          ),
        ),
        issuesOf(
          roundRulesSchema.safeParse(
            withPolicies([
              { ...interjectionDefaults.poi, requestLapseMs: null },
            ]),
          ),
        ),
      ],
      expected: [
        ['interaction.interjections.0.requestLapseMs'],
        ['interaction.interjections.0.requestLapseMs'],
      ],
    });
  });

  test('excluded speeches are declared ones (INTJ-7)', () => {
    assert({
      given:
        'a point excluding the 1AR, then one excluding a speech nobody declared',
      should: 'accept the first and refuse the second at its except list',
      actual: [
        issuesOf(
          roundRulesSchema.safeParse(
            withPolicies([{ ...interjectionDefaults.poi, except: ['1AR'] }]),
          ),
        ),
        issuesOf(
          roundRulesSchema.safeParse(
            withPolicies([{ ...interjectionDefaults.poi, except: ['WR'] }]),
          ),
        ),
      ],
      expected: [[], ['interaction.interjections.0.except']],
    });
  });
});

/** A four-team format whose sides may or may not sit on benches. */
const fourTeamDefinition = (
  sides: FormatDefinition['sides'],
  interjections: FormatDefinition['configurable']['interaction']['interjections'],
): FormatDefinition => {
  const segments = sides.map((side) => ({
    key: side.short,
    label: side.label,
    type: 'speech' as const,
    speak: { rights: 'one' as const, seat: sideSeat(side.key) },
    defaultDurationMs: 300_000,
  }));
  return {
    version: 2,
    sides,
    seats: {
      sides: Object.fromEntries(sides.map((side) => [side.key, 1])),
      speakers: 0,
      judges: 1,
      moderators: 0,
    },
    outcome: { kind: 'ranking', of: 'sides' },
    segments,
    configurable: {
      timing: {
        segmentDurationMs: Object.fromEntries(
          segments.map((segment) => [
            segment.key,
            { min: 30_000, max: 600_000 },
          ]),
        ),
        countdownMs: { min: 0, max: 60_000 },
      },
      inRoundPrep: null,
      preRoundPrep: null,
      resolutionDraw: null,
      interaction: { interjections, yield: null },
    },
  };
};

describe('benches (INTJ-6)', () => {
  const benched = [...fourTeams];
  const unbenched = fourTeams.map(({ bench: _bench, ...side }) => side);
  test('a point from the other bench', () => {
    assert({
      given: 'four teams on two benches offering points from the other bench',
      should: 'parse, the default offer naming the other bench',
      actual: {
        issues: issuesOf(
          formatDefinitionSchema.safeParse(
            fourTeamDefinition(benched, [
              defaultOfferOf('poi', { sides: benched }),
            ]),
          ),
        ),
        from: defaultOfferOf('poi', { sides: benched }).from,
      },
      expected: { issues: [], from: 'other-bench' },
    });
  });

  test('benches on some sides, on one bench, or asked of a format without them', () => {
    const [first, ...rest] = unbenched;
    assert({
      given:
        'one side on a bench, every side on the same bench, and other-bench points in a format with no benches',
      should: 'refuse each',
      actual: [
        issuesOf(
          formatDefinitionSchema.safeParse(
            fourTeamDefinition(
              [{ ...first!, bench: 'government' }, ...rest],
              [],
            ),
          ),
        ),
        issuesOf(
          formatDefinitionSchema.safeParse(
            fourTeamDefinition(
              unbenched.map((side) => ({ ...side, bench: 'government' })),
              [],
            ),
          ),
        ),
        issuesOf(
          formatDefinitionSchema.safeParse(
            fourTeamDefinition(unbenched, [
              defaultOfferOf('poi', { sides: benched }),
            ]),
          ),
        ),
      ],
      expected: [
        ['sides'],
        ['sides'],
        ['configurable.interaction.interjections.0.from'],
      ],
    });
  });
});

describe('a Room’s setting (INTJ-1)', () => {
  test('freezes the offer’s structure with the Room’s timings', () => {
    const offer = defaultOfferOf('poi', { sides: [] });
    assert({
      given: 'the default offer of a point and the setting a Room starts from',
      should: 'freeze exactly the default policy',
      actual: interjectionPolicyOf(offer, defaultSettingFor(offer)),
      expected: interjectionDefaults.poi,
    });
  });

  test('an offer bound wider than Daisy allows', () => {
    assert({
      given: 'a definition offering points of up to a minute',
      should: 'refuse the bound at its field',
      actual: issuesOf(
        formatDefinitionSchema.safeParse({
          ...oneOnOneFormatFixture,
          configurable: {
            ...oneOnOneFormatFixture.configurable,
            interaction: {
              ...oneOnOneFormatFixture.configurable.interaction,
              interjections: [
                {
                  ...defaultOfferOf('poi', { sides: [] }),
                  maxDurationMs: { min: 5_000, max: 60_000 },
                },
              ],
            },
          },
        }),
      ),
      expected: ['configurable.interaction.interjections.0.maxDurationMs'],
    });
  });
});
