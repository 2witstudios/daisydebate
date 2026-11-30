import type { z } from 'zod';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { ballotCategories } from './ballot';
import { ballotSchemaFor } from './ballot-schema';
import { daisyWinnerBallot } from './ballot-definition';
import { roomConfigSchema } from './room';
import { defaultOfferOf, defaultSettingFor } from './interjection';
import { roundRulesSchema } from './format';
import { runtimeCheckpointSchema, emptyRuntimeCheckpointFor } from './round';
import { twoSides } from './seats';
import { parseOutcome } from './parse-outcome.test-support';

setupRitewayBun();

const id = 'k2v9x0f4m8q3w1z7c5n6b4d2';

describe('room config', () => {
  const config = {
    preRoundPrep: { enabled: true, durationMs: 1_200_000 },
    resolutionDraw: { enabled: false },
    inRoundPrep: { enabled: true, budgetMsPerSide: 240_000 },
    speechTiming: {
      countdownMs: 10_000,
      segmentDurationOverrides: { NC: 360_000 },
    },
    interjections: [defaultSettingFor(defaultOfferOf('poi', { sides: [] }))],
    yielding: { allowed: true, returnsTime: true },
  };

  test('accepts a full config and keeps it verbatim', () => {
    assert({
      given: 'a room config choosing every capability',
      should: 'parse to an equal value',
      actual: parseOutcome(roomConfigSchema, config),
      expected: { data: config },
    });
  });

  test('spells declined as enabled false, and nothing else', () => {
    const declined = roomConfigSchema.safeParse({
      ...config,
      preRoundPrep: { enabled: false },
      resolutionDraw: { enabled: false },
      inRoundPrep: { enabled: false },
    });
    assert({
      given: 'both preps declined',
      should: 'accept them',
      actual: declined.success ? declined.data.preRoundPrep : declined.error,
      expected: { enabled: false },
    });
    assert({
      given: 'a prep disabled by an enabled:false flag at the wrong level',
      should: 'reject it: forbidden is the null capability, not a flag',
      actual: parseOutcome(roomConfigSchema, {
        ...config,
        inRoundPrep: { enabled: true, budgetMsPerSide: -1 },
      }),
      expected: { issues: ['inRoundPrep.budgetMsPerSide'] },
    });
  });

  test('rejects a non-member of a permitted set', () => {
    assert({
      given: 'the retired interruption policy',
      should: 'reject it at the boundary',
      actual: parseOutcome(roomConfigSchema, {
        ...config,
        interruptions: { mode: 'enabled', minRemainingMs: 30_000 },
      }),
      expected: { issues: ['(root)'] },
    });
  });
});

describe('round rules', () => {
  const rules = {
    version: 3,
    sides: [...twoSides],
    seats: {
      sides: { affirmative: 1, negative: 1 },
      speakers: 0,
      judges: 1,
      moderators: 0,
    },
    outcome: { kind: 'winner' },
    segments: [
      {
        key: 'A1',
        label: 'Affirmative speech',
        type: 'speech',
        speak: {
          rights: 'one',
          seat: { kind: 'side', side: 'affirmative', slot: 0 },
        },
        durationMs: 60_000,
      },
      {
        key: 'CX',
        label: 'Cross-examination',
        type: 'cross_ex',
        speak: {
          rights: 'all',
          lead: { kind: 'side', side: 'negative', slot: 0 },
        },
        durationMs: 45_000,
      },
    ],
    inRoundPrep: null,
    countdownMs: 0,
    interaction: {
      yield: null,
      interjections: [],
    },
  };

  test('accepts the resolved rules verbatim', () => {
    assert({
      given: 'resolved rules with every field traced to an input',
      should: 'parse to an equal value',
      actual: parseOutcome(roundRulesSchema, rules),
      expected: { data: rules },
    });
  });

  test('is strict about unknown fields and resolved durations', () => {
    assert({
      given:
        'rules carrying a pre-round prep policy, which never reaches a round',
      should: 'reject them',
      actual: parseOutcome(roundRulesSchema, {
        ...rules,
        preRoundPrep: { enabled: true, durationMs: 60_000 },
        resolutionDraw: { enabled: false },
      }),
      expected: { issues: ['(root)'] },
    });
    assert({
      given: 'a segment duration that is a range rather than a resolved value',
      should: 'reject it',
      actual: parseOutcome(roundRulesSchema, {
        ...rules,
        segments: rules.segments.map((segment, index) =>
          index === 0 ? { ...segment, durationMs: 0 } : segment,
        ),
      }),
      expected: { issues: ['segments.0.durationMs'] },
    });
  });
});

describe('runtime checkpoint', () => {
  test('accepts the empty checkpoint and keeps the stored key spelling', () => {
    assert({
      given: 'the checkpoint a fresh round hydrates with',
      should: 'parse to an equal value',
      actual: parseOutcome(
        runtimeCheckpointSchema,
        emptyRuntimeCheckpointFor({ sides: twoSides }),
      ),
      expected: {
        data: {
          version: 2,
          prep_consumed_ms: { affirmative: 0, negative: 0 },
          prep: { phase: 'idle' },
          interjection: { phase: 'none' },
          request_cooldowns: [],
          incident: { phase: 'none' },
          start_gate: null,
          clock_stops: [],
        },
      },
    });
  });

  test('accepts a live prep anchor, a speaking interjection and a cooldown', () => {
    const live = {
      version: 2,
      prep_consumed_ms: { affirmative: 30_000, negative: 0 },
      prep: {
        phase: 'running',
        side: 'affirmative',
        started_at: '2026-01-01T00:04:00.000Z',
      },
      interjection: {
        phase: 'speaking',
        holder_participant_id: id,
        kind: 'poi',
        granted_at: '2026-01-01T00:04:30.000Z',
        queue: [],
      },
      request_cooldowns: [
        {
          participant_id: id,
          kind: 'poi',
          until: '2026-01-01T00:04:35.000Z',
        },
      ],
      start_gate: null,
      incident: {
        phase: 'resuming',
        since: '2026-01-01T00:04:40.000Z',
        cause: 'room_retired',
        resume_point: null,
        until: '2026-01-01T00:04:50.000Z',
      },
      clock_stops: [
        { from: '2026-01-01T00:04:10.000Z', to: '2026-01-01T00:04:20.000Z' },
      ],
    };
    assert({
      given: 'a checkpoint holding running prep and an accepted point',
      should: 'parse to an equal value',
      actual: parseOutcome(runtimeCheckpointSchema, live),
      expected: { data: live },
    });
    assert({
      given: 'a checkpoint whose prep consumption is negative',
      should: 'reject it',
      actual: parseOutcome(runtimeCheckpointSchema, {
        ...live,
        prep_consumed_ms: { affirmative: -1, negative: 0 },
      }),
      expected: { issues: ['prep_consumed_ms.affirmative'] },
    });
  });
});

describe('ballot scores', () => {
  const ballotScoresSchema = ballotSchemaFor(daisyWinnerBallot, {
    sides: ['affirmative', 'negative'],
    speakers: [],
    segments: [],
  }).shape.scores as z.ZodType;
  const scores = {
    affirmative: Object.fromEntries(
      ballotCategories.map((category, index) => [category, (index % 5) + 1]),
    ),
    negative: Object.fromEntries(
      ballotCategories.map((category) => [category, 3]),
    ),
  };

  test('accepts ten category scores for each side', () => {
    assert({
      given: 'one score per category per side inside 1-5',
      should: 'parse to an equal value',
      actual: parseOutcome(ballotScoresSchema, scores),
      expected: { data: scores },
    });
  });

  test('rejects a score outside the rubric range', () => {
    assert({
      given: 'a zero score',
      should: 'reject it',
      actual: parseOutcome(ballotScoresSchema, {
        ...scores,
        affirmative: { ...scores.affirmative, thesis: 0 },
      }),
      expected: { issues: ['affirmative.thesis'] },
    });
    assert({
      given: 'a missing category',
      should: 'reject it',
      actual: parseOutcome(ballotScoresSchema, {
        ...scores,
        negative: Object.fromEntries(
          Object.entries(scores.negative).filter(
            ([category]) => category !== 'thesis',
          ),
        ),
      }).issues?.includes('negative.thesis'),
      expected: true,
    });
  });
});
