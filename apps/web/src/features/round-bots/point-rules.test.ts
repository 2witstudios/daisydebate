import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { pointRulesOf } from './point-rules';

setupRitewayBun();

const point = {
  role: 'opponent' as const,
  owner: 'speaker',
  policy: {
    maxDurationMs: 15_000,
    protectedStartMs: 60_000,
    protectedEndMs: 60_000,
    requestLapseMs: 10_000,
  },
  allies: ['mate'],
  seatOrder: ['speaker', 'bot', 'mate'],
  speechMs: 420_000,
};
const claim = (
  over: Partial<{
    segmentType: 'speech' | 'cross_ex';
    interjections: boolean;
    point: typeof point | null;
  }> = {},
) => ({
  scope: { roundId: 'round', roundParticipantId: 'bot' },
  segmentType: over.segmentType ?? 'speech',
  record: {
    sequence: 4,
    interjections: over.interjections ?? true,
    lines: [
      { participantId: 'speaker', endedAtMs: 1_000 },
      { participantId: 'bot', endedAtMs: 2_000 },
    ],
    point: over.point === undefined ? point : over.point,
  },
});

describe('pointRulesOf (BOTI-1)', () => {
  test('a seat in a Round whose frozen fact is on', () => {
    assert({
      given: 'an opponent’s claim on a speech in a Round that takes bot points',
      should: 'carry its part, its policy and its own stored lines',
      actual: pointRulesOf(claim()),
      expected: {
        roundId: 'round',
        sequence: 4,
        self: 'bot',
        role: 'opponent',
        allies: ['mate'],
        seatOrder: ['speaker', 'bot', 'mate'],
        policy: point.policy,
        speechMs: 420_000,
        ownLinesEndedAtMs: [2_000],
      },
    });
  });

  test('a seat that does nothing new', () => {
    assert({
      given:
        'the Round’s fact off, a cross-examination, and a seat with no part',
      should: 'take no part in points',
      actual: [
        pointRulesOf(claim({ interjections: false })),
        pointRulesOf(claim({ segmentType: 'cross_ex' })),
        pointRulesOf(claim({ point: null })),
      ],
      expected: [null, null, null],
    });
  });
});
