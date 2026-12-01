import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  emptyRuntimeCheckpointFor,
  roundStatuses,
  runtimeCheckpointSchema,
} from './round';
import { twoSides } from './seats';
import { isRoundEndState, isRoundLifecycle } from './round-lifecycle';
import { type RoundOutcome } from './round-outcome';

setupRitewayBun();

const started = '2026-10-12T18:00:00.000Z';
const ended = '2026-10-12T18:30:00.000Z';
const instants = [null, started] as const;
const endings = [null, ended] as const;
const outcomes: readonly (RoundOutcome | null)[] = [
  null,
  { kind: 'winner', side: 'affirmative' },
];

/** Every way the four lifecycle columns can be filled, as `status/started/ended/outcome`. */
const combinations = roundStatuses.flatMap((status) =>
  instants.flatMap((startedAt) =>
    endings.flatMap((completedAt) =>
      outcomes.map((outcome) => ({ status, startedAt, completedAt, outcome })),
    ),
  ),
);
const named = (round: (typeof combinations)[number]) =>
  [
    round.status,
    round.startedAt === null ? '-' : 'started',
    round.completedAt === null ? '-' : 'ended',
    round.outcome?.kind === 'winner' ? round.outcome.side : '-',
  ].join('/');

describe('the Round lifecycle contract', () => {
  test('each status holds only the instants and result it can have', () => {
    assert({
      given: 'every combination of status, start, end and outcome',
      should:
        'hold exactly the ones the engine lifecycle and rounds_lifecycle_check hold',
      actual: combinations.filter(isRoundLifecycle).map(named),
      expected: [
        'opening/-/-/-',
        'active/started/-/-',
        'completed/started/ended/-',
        'completed/started/ended/affirmative',
        'abandoned/-/ended/-',
        'abandoned/started/ended/-',
      ],
    });
  });

  test('an ending is the same rule without the start', () => {
    assert({
      given: 'every combination, read for its ending alone',
      should: 'hold an ending exactly when some start makes it a lifecycle',
      actual: combinations.filter(
        (round) =>
          isRoundEndState(round) !==
          instants.some((startedAt) =>
            isRoundLifecycle({ ...round, startedAt }),
          ),
      ),
      expected: [],
    });
  });
});

describe('the runtime checkpoint', () => {
  const parses = (value: unknown) =>
    runtimeCheckpointSchema.safeParse(value).success;
  const empty = emptyRuntimeCheckpointFor({ sides: twoSides });

  test('prep is one state, so prep and its lead never hold at once (INTX-1)', () => {
    assert({
      given:
        'a checkpoint in prep, one in the lead after prep, and one claiming both',
      should: 'accept each alone and refuse both at once',
      actual: [
        parses({
          ...empty,
          prep: { phase: 'running', side: 'affirmative', started_at: started },
        }),
        parses({ ...empty, prep: { phase: 'lead', ended_at: ended } }),
        parses({
          ...empty,
          prep: {
            phase: 'running',
            side: 'affirmative',
            started_at: started,
            ended_at: ended,
          },
        }),
      ],
      expected: [true, true, false],
    });
  });

  test('a seat asks once at a time', () => {
    const request = {
      participant_id: 'a'.repeat(24),
      kind: 'poi',
      requested_at: started,
    };
    const speaking = {
      phase: 'speaking',
      holder_participant_id: 'b'.repeat(24),
      kind: 'bench',
      granted_at: started,
    };
    assert({
      given:
        'one request, the same seat asking twice, none listed, a queue, a doubled queue, and a holder queued behind themselves',
      should: 'accept only the one request and the single queue',
      actual: [
        parses({
          ...empty,
          interjection: { phase: 'requested', requests: [request] },
        }),
        parses({
          ...empty,
          interjection: { phase: 'requested', requests: [request, request] },
        }),
        parses({
          ...empty,
          interjection: { phase: 'requested', requests: [] },
        }),
        parses({
          ...empty,
          interjection: { ...speaking, queue: [request] },
        }),
        parses({
          ...empty,
          interjection: { ...speaking, queue: [request, request] },
        }),
        parses({
          ...empty,
          interjection: {
            ...speaking,
            queue: [{ ...request, participant_id: 'b'.repeat(24) }],
          },
        }),
      ],
      expected: [true, false, false, true, false, false],
    });
  });

  test('a seat waits out one cooldown per kind', () => {
    const cooldown = {
      participant_id: 'a'.repeat(24),
      kind: 'poi',
      until: started,
    };
    assert({
      given: 'one cooldown, the same seat and kind twice, and two kinds',
      should: 'refuse only the doubled cooldown',
      actual: [
        parses({ ...empty, request_cooldowns: [cooldown] }),
        parses({ ...empty, request_cooldowns: [cooldown, cooldown] }),
        parses({
          ...empty,
          request_cooldowns: [cooldown, { ...cooldown, kind: 'hand' }],
        }),
      ],
      expected: [true, false, true],
    });
  });
});
