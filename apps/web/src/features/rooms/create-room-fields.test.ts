import { defaultOfferOf } from '@daisy/protocol/interjection';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { freestyleChoice, unequalTemplate } from './assembly.test-support';
import { createRoomDraft } from './create-room-draft';
import { resolveRoomConfiguration } from '@daisy/debate-engine';
import { draftFormValues, readRoomDraft } from './create-room-fields';
import { prepareRoomDraft } from './prepare-room-draft';

setupRitewayBun();
/** The standard with the unequal fixture's seats and fractional timings. */
const choice = () => ({
  ...unequalTemplate,
  formatId: 'freestyle',
  role: 'standard' as const,
});

describe('native room draft fields', () => {
  test('a template that forbids points of information and yielding, made Custom', () => {
    // Tab's Open conversation forbids both, so its preset holds null for each.
    const template = {
      ...unequalTemplate,
      definition: {
        ...unequalTemplate.definition,
        configurable: {
          ...unequalTemplate.definition.configurable,
          interaction: { interjections: [], yield: null },
        },
      },
      preset: {
        ...unequalTemplate.preset,
        config: {
          ...unequalTemplate.preset.config,
          interjections: [],
          yielding: null,
        },
      },
    };
    const fields = draftFormValues(createRoomDraft(template));
    const read = readRoomDraft({ ...fields, format: 'custom' }, [template]);
    const compiled =
      read.ok &&
      resolveRoomConfiguration(read.draft.definition, read.draft.config);
    assert({
      given:
        'a template whose preset forbids points of information and yielding, posted as a Custom room',
      should:
        'compile, committing the template’s settings as chosen: the Custom room forbids what the template forbade',
      actual: read.ok && {
        custom: read.draft.custom,
        compiled: compiled && compiled.ok,
        interjections: read.draft.config.interjections,
        yielding: read.draft.config.yielding,
      },
      expected: {
        custom: true,
        compiled: true,
        interjections: [],
        yielding: null,
      },
    });
    const form = new FormData();
    for (const [name, value] of Object.entries({
      ...fields,
      format: 'custom',
      title: 'A conversation',
      visibility: 'public',
      resolutionMethod: 'custom',
      customResolution: 'Proof cities should fund transit',
    }))
      form.set(name, value);
    assert({
      given: 'the same Custom room submitted through the native create form',
      should:
        'reach the create: the definition it sends forbids what the template forbade',
      actual: prepareRoomDraft(form, [template]).kind,
      expected: 'submit',
    });
  });
  test('exact round trip', () => {
    const draft = createRoomDraft(choice());
    const read = readRoomDraft(draftFormValues(draft), [choice()]);
    assert({
      given:
        'a native form containing a standard with unequal seats and fractional durations',
      should: 'preserve all settings without silently making it Custom',
      actual: read.ok && [
        read.draft.custom,
        read.draft.definition.segments,
        read.draft.config,
      ],
      expected: [false, draft.definition.segments, draft.config],
    });
  });
  test('native edits are authoritative inputs', () => {
    const fields = draftFormValues(createRoomDraft(choice()));
    const read = readRoomDraft(
      { ...fields, 'duration.preRound': '0:00', ranked: 'on' },
      [choice()],
    );
    assert({
      given: 'changed prep submitted before hydration while Ranked is checked',
      should: 'keep the edit and make Custom unranked',
      actual: read.ok && [
        read.draft.custom,
        read.draft.ranked,
        read.draft.config.preRoundPrep,
      ],
      expected: [true, false, { enabled: false }],
    });
  });
  test('malformed timings', () => {
    const fields = draftFormValues(createRoomDraft(choice()));
    assert({
      given: 'a negative duration or malformed seconds',
      should: 'refuse before sending a create command',
      actual: ['-1:00', '1:99'].map(
        (duration) =>
          readRoomDraft({ ...fields, 'duration.segment.0': duration }, [
            choice(),
          ]).ok,
      ),
      expected: [false, false],
    });
  });
  test('a standard submitted without settings fields creates at its catalog preset', () => {
    const source = choice();
    const preset = createRoomDraft(source);
    const read = readRoomDraft(
      {
        basis: draftFormValues(preset).basis ?? '',
        format: 'freestyle',
        resolutionMethod: 'custom',
        intent: 'create',
      },
      [source],
    );
    assert({
      given:
        'the redesigned form, which renders settings only for Custom, posting a standard',
      should: 'create that standard at its preset without inventing Custom',
      actual: read.ok && [
        read.draft.custom,
        read.draft.config,
        read.draft.definition.segments,
      ],
      expected: [false, preset.config, preset.definition.segments],
    });
  });
  test('Custom supports structural edits and POI independent of template capabilities', () => {
    const fields = draftFormValues(createRoomDraft(choice()));
    const read = readRoomDraft(
      {
        ...fields,
        format: 'custom',
        segmentCount: '3',
        'segment.2.key': 'extra',
        'segment.2.label': 'Additional reply',
        'segment.2.type': 'speech',
        'segment.2.side': 'affirmative',
        'segment.2.slot': '0',
        'duration.segment.2': '2:00',
        questionStyle: 'poi',
        resolutionMethod: 'strike',
      },
      [choice()],
    );
    assert({
      given:
        'a template that forbids strike and points of information, customized with a speech and POI',
      should:
        'compile a separate Custom definition supporting the requested rules',
      actual: read.ok && [
        read.draft.custom,
        read.draft.definition.segments.length,
        read.draft.definition.configurable.resolutionDraw !== null,
        read.draft.config.interjections.find((one) => one.kind === 'poi')
          ?.enabled,
      ],
      expected: [true, 3, true, true],
    });
  });
  test('the draft refuses an unled cross-examination as the server does (INTX-10)', () => {
    const source = choice();
    const withCrossEx = {
      ...source,
      definition: {
        ...source.definition,
        segments: [
          ...source.definition.segments,
          {
            key: 'CX',
            label: 'Cross-examination',
            type: 'cross_ex' as const,
            speak: { rights: 'all' as const, lead: null },
            defaultDurationMs: 120_000,
          },
        ],
        configurable: {
          ...source.definition.configurable,
          timing: {
            ...source.definition.configurable.timing,
            segmentDurationMs: {
              ...source.definition.configurable.timing.segmentDurationMs,
              CX: { min: 60_000, max: 180_000 },
            },
          },
        },
      },
    };
    const fields = {
      ...draftFormValues(createRoomDraft(withCrossEx)),
      format: 'custom',
    };
    const blank = readRoomDraft(
      { ...fields, 'segment.2.side': '', 'segment.2.slot': '' },
      [withCrossEx],
    );
    const named = readRoomDraft(
      { ...fields, 'segment.2.side': 'affirmative', 'segment.2.slot': '0' },
      [withCrossEx],
    );
    assert({
      given:
        'a stored template whose cross-examination names no asker, drafted with the asker left blank, then with the first affirmative asking',
      should: 'refuse the blank draft and accept the named one',
      actual: [blank.ok, named.ok],
      expected: [false, true],
    });
  });

  test('a preset that takes points of information keeps its own timing', () => {
    const source = choice();
    const timing = {
      kind: 'poi',
      enabled: true,
      maxDurationMs: 10_000,
      protectedStartMs: 30_000,
      protectedEndMs: 30_000,
      requestLapseMs: 5_000,
      requestCooldownMs: 0,
    } as const;
    const withPoints = {
      ...source,
      definition: {
        ...source.definition,
        configurable: {
          ...source.definition.configurable,
          interaction: {
            ...source.definition.configurable.interaction,
            interjections: [defaultOfferOf('poi', source.definition)],
          },
        },
      },
      preset: {
        ...source.preset,
        config: { ...source.preset.config, interjections: [timing] },
      },
    };
    const read = readRoomDraft(
      {
        ...draftFormValues(createRoomDraft(withPoints)),
        questionStyle: 'poi',
      },
      [withPoints],
    );
    assert({
      given: 'a preset whose points of information use 30 s protected time',
      should: 'keep that timing rather than Daisy’s defaults',
      actual: read.ok && read.draft.config.interjections,
      expected: [timing],
    });
  });
});

test('database JSON key order cannot customize an untouched standard', () => {
  const source = choice();
  const reordered = {
    ...source,
    definition: {
      ...source.definition,
      configurable: {
        ...source.definition.configurable,
        timing: {
          ...source.definition.configurable.timing,
          segmentDurationMs: Object.fromEntries(
            Object.entries(
              source.definition.configurable.timing.segmentDurationMs,
            ).reverse(),
          ),
        },
      },
    },
  };
  const read = readRoomDraft(draftFormValues(createRoomDraft(reordered)), [
    reordered,
  ]);
  assert({
    given:
      'a standard returned from JSONB with timing keys in a different order',
    should: 'remain Standard and eligible for Ranked until a rule changes',
    actual: read.ok && read.draft.custom,
    expected: false,
  });
});

test('native standard switching never carries a checked Ranked flag into the replacement preset', () => {
  const fields = {
    ...draftFormValues(createRoomDraft(unequalTemplate)),
    format: 'freestyle',
    ranked: 'on',
  };
  const read = readRoomDraft(fields, [unequalTemplate, freestyleChoice]);
  assert({
    given:
      'a checked Ranked flag posted while switching a template to the standard',
    should:
      'restore the standard while leaving Ranked off, as the enhanced editor does',
    actual: read.ok && [
      read.draft.basis.formatId,
      read.draft.ranked,
      read.draft.resolutionMethod,
    ],
    expected: ['freestyle', false, 'strike'],
  });
});

test('Custom floor rules do not inherit a template prohibition on ending a speech', () => {
  const base = choice();
  const source = {
    ...base,
    preset: {
      ...base.preset,
      config: { ...base.preset.config, yielding: null },
    },
  };
  const read = readRoomDraft(
    {
      ...draftFormValues(createRoomDraft(source)),
      format: 'custom',
      yielding: 'on',
      returnsTime: 'on',
    },
    [source],
  );
  assert({
    given: 'a template with no yielding rule and a host enabling it in Custom',
    should: 'apply the host’s chosen floor rule',
    actual: read.ok && read.draft.config.yielding,
    expected: { allowed: true, returnsTime: true },
  });
});
