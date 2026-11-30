import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  competitionTypes,
  emptyRuntimeCheckpointFor,
  roundStatuses,
  runtimeCheckpointSchema,
} from './round';
import { formatDefinitionSchema } from './format';
import { errorSchema, ratingStyles } from './primitives';
import { parseOutcome } from './parse-outcome.test-support';
import { oneOnOneFormatFixture } from './format-fixtures.test-support';

setupRitewayBun();

const id = 'k2v9x0f4m8q3w1z7c5n6b4d2';

const oneOnOne = oneOnOneFormatFixture;

describe('identifier shape', () => {
  test('accepts exactly cuid2 and rejects every other identifier form', () => {
    const rejections = [
      ['a canonical legacy UUID', '0f0e6d1c-2b3a-4455-9a8b-7c6d5e4f3a21'],
      ['an uppercase UUID', '0F0E6D1C-2B3A-4455-9A8B-7C6D5E4F3A21'],
      ['a UUID without dashes', '0f0e6d1c2b3a44559a8b7c6d5e4f3a21'],
      ['a braced UUID', '{0f0e6d1c-2b3a-4455-9a8b-7c6d5e4f3a21}'],
      ['a 23-character truncated cuid2', id.slice(1)],
      ['a 25-character padded id', `${id}a`],
      ['an empty identifier', ''],
      ['an arbitrary string', 'not-an-identifier'],
      ['an identifier with spaces', `${id} `],
    ] as const;
    for (const [given, identifier] of rejections)
      assert({
        given: `an interjection's holder that is ${given}`,
        should: 'reject it at the trust boundary',
        actual: parseOutcome(runtimeCheckpointSchema, {
          ...emptyRuntimeCheckpointFor(oneOnOneFormatFixture),
          interjection: {
            phase: 'speaking',
            holder_participant_id: identifier,
            kind: 'poi',
            granted_at: '2026-01-01T00:00:00.000Z',
            queue: [],
          },
        }),
        expected: { issues: ['interjection.holder_participant_id'] },
      });
  });
});

describe('error schema', () => {
  test('accepts a stable invariant identity on invariant errors', () => {
    const invariantError = {
      version: 1,
      type: 'error',
      code: 'INVARIANT',
      message: 'Domain operation is not allowed',
      requestId: 'request-1',
      invariantId: 'round.live.exactly-one-open-segment',
    };
    assert({
      given: 'a version 1 invariant error with its registered identity',
      should: 'accept the portable error contract',
      actual: parseOutcome(errorSchema, invariantError),
      expected: { data: invariantError },
    });
  });

  test('accepts the payload-too-large code', () => {
    const tooLarge = {
      version: 1,
      type: 'error',
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body too large',
      requestId: 'request-1',
    };
    assert({
      given: 'a version 1 error reporting an oversized request body',
      should: 'accept the portable error contract',
      actual: parseOutcome(errorSchema, tooLarge),
      expected: { data: tooLarge },
    });
  });
});

describe('competition vocabulary', () => {
  test('names the competition types, ladders and statuses', () => {
    assert({
      given: 'the competition vocabulary',
      should: 'be exactly ranked and casual, the one unranked type (DEC-233)',
      actual: competitionTypes,
      expected: ['ranked', 'casual'],
    });
    assert({
      given: 'the rating ladder vocabulary',
      should: 'be exactly Freestyle, the one Daisy standard (ADR 0142)',
      actual: ratingStyles,
      expected: ['freestyle'],
    });
    assert({
      given: 'the status vocabulary',
      should: 'be scheduled, active, completed and abandoned',
      actual: roundStatuses,
      expected: ['opening', 'active', 'completed', 'abandoned'],
    });
  });
});

describe('format definition', () => {
  test('accepts the one-on-one definition and keeps it verbatim', () => {
    assert({
      given: 'the one-on-one definition',
      should: 'parse to an equal value',
      actual: parseOutcome(formatDefinitionSchema, oneOnOne),
      expected: { data: oneOnOne },
    });
  });

  test('requires the timing bounds to correspond exactly to the segments', () => {
    const extra = {
      ...oneOnOne,
      configurable: {
        ...oneOnOne.configurable,
        timing: {
          ...oneOnOne.configurable.timing,
          segmentDurationMs: {
            ...oneOnOne.configurable.timing.segmentDurationMs,
            ZZ: { min: 60_000, max: 300_000 },
          },
        },
      },
    };
    const missing = {
      ...oneOnOne,
      configurable: {
        ...oneOnOne.configurable,
        timing: {
          ...oneOnOne.configurable.timing,
          segmentDurationMs: {
            AC: oneOnOne.configurable.timing.segmentDurationMs.AC,
          },
        },
      },
    };
    assert({
      given: 'a bounds entry for a segment that does not exist',
      should: 'reject it',
      actual: parseOutcome(formatDefinitionSchema, extra),
      expected: {
        issues: ['configurable.timing.segmentDurationMs'],
      },
    });
    assert({
      given: 'a definition whose bounds miss a segment',
      should: 'reject it',
      actual: parseOutcome(formatDefinitionSchema, missing),
      expected: { issues: ['configurable.timing.segmentDurationMs'] },
    });
  });

  test('requires unique segment keys', () => {
    const duplicated = {
      ...oneOnOne,
      segments: [
        oneOnOne.segments[0],
        oneOnOne.segments[0],
        oneOnOne.segments[1],
      ],
    };
    assert({
      given: 'two segments sharing a key',
      should: 'reject them, and the bounds that no longer correspond',
      actual: parseOutcome(formatDefinitionSchema, duplicated),
      expected: {
        issues: ['segments', 'configurable.timing.segmentDurationMs'],
      },
    });
  });

  test('requires every segment to carry its default duration', () => {
    const untimed = {
      ...oneOnOne,
      segments: [
        {
          key: 'AC',
          label: 'Affirmative constructive',
          type: 'speech',
          speak: {
            rights: 'one',
            seat: { kind: 'side', side: 'affirmative', slot: 0 },
          },
        },
      ],
    };
    assert({
      given: 'a segment without a defaultDurationMs',
      should: 'reject it',
      actual: parseOutcome(formatDefinitionSchema, untimed),
      expected: { issues: ['segments.0.defaultDurationMs'] },
    });
  });

  test('keeps the capabilities nullable, so a null forbids outright', () => {
    const spartan = {
      ...oneOnOne,
      configurable: {
        ...oneOnOne.configurable,
        inRoundPrep: null,
        preRoundPrep: null,
        resolutionDraw: null,
        interaction: {
          interjections: [],
          yield: null,
        },
      },
    };
    assert({
      given:
        'a definition that forbids prep and points of information outright',
      should: 'accept it: null is forbidden, not disabled',
      actual: parseOutcome(formatDefinitionSchema, spartan),
      expected: { data: spartan },
    });
  });
});
