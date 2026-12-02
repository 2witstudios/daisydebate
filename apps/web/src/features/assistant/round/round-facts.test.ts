import { instantMs } from '@daisy/clock';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import type { RoundView } from '@daisy/protocol/round-view';
import { caller } from '../../room-runtime/operations.test-support';
import { round } from '../../round-runtime/round.test-support';
import { roundFactsOf, roundTranscriptOf } from './round-facts';

setupRitewayBun();

const [seated] = round.participants;
const mine = seated && 'id' in seated ? seated.id : '';
const NOW = instantMs('2026-10-05T18:00:00.000Z');
const [first, second] = round.rules.segments;
const opponent = {
  id: 'p2n6p8r2t4v6x8z1k3b5c7d9',
  actorId: 'a2n6p8r2t4v6x8z1k3b5c7d9',
  kind: 'human' as const,
  label: 'Their Real Name',
  seat: { kind: 'side' as const, side: 'negative' as const, slot: 0 },
};
/** The fixture Round with its first speech over and its second live. */
const live = {
  ...round,
  status: 'in_progress',
  participants: [...round.participants, opponent],
  segments: [
    {
      id: 's1n6p8r2t4v6x8z1k3b5c7d9',
      sequence: 0,
      type: first!.type,
      rulesSegmentKey: first!.key,
      startedAt: '2026-10-05T17:50:00.000Z',
      endedAt: '2026-10-05T17:56:00.000Z',
      durationMs: 360_000,
      returnedMs: 0,
    },
    {
      id: 's2n6p8r2t4v6x8z1k3b5c7d9',
      sequence: 1,
      type: second!.type,
      rulesSegmentKey: second!.key,
      startedAt: '2026-10-05T17:57:00.000Z',
      endedAt: null,
      durationMs: 180_000,
      returnedMs: 0,
    },
  ],
} as unknown as RoundView;

describe('roundFactsOf', () => {
  test('a live Round', () => {
    const facts = roundFactsOf(live, caller.actorId, NOW);
    assert({
      given: 'a Round whose first speech is over and second is live',
      should: 'name the member’s seat by its side and say which speech is live',
      actual: [
        facts.resolution,
        facts.seat,
        facts.speeches
          .slice(0, 3)
          .map((speech) => [speech.key, speech.state, speech.minutes]),
      ],
      expected: [
        round.topic,
        'Affirmative',
        [
          [first!.key, 'done', 6],
          [second!.key, 'live', 3],
          [round.rules.segments[2]!.key, 'upcoming', 0],
        ],
      ],
    });
  });

  test('never a name', () => {
    const text = JSON.stringify(roundFactsOf(live, caller.actorId, NOW));
    assert({
      given: 'a Round whose seats carry people’s names',
      should: 'tell none of them',
      actual: [text.includes('Their Real Name'), text.includes('Member')],
      expected: [false, false],
    });
  });

  test('someone with no seat', () => {
    assert({
      given: 'an actor who holds no seat in the Round',
      should: 'report no seat',
      actual: roundFactsOf(live, 'someone-else', NOW).seat,
      expected: null,
    });
  });

  test('prep left', () => {
    const budget = round.rules.inRoundPrep?.budgetMsPerSide ?? 0;
    const spending = {
      ...live,
      checkpoint: {
        ...live.checkpoint,
        prep_consumed_ms: { affirmative: 30_000, negative: 0 },
        prep: {
          phase: 'running',
          side: 'affirmative',
          started_at: '2026-10-05T17:59:50.000Z',
        },
      },
    } as unknown as RoundView;
    assert({
      given:
        'a side that has spent 30 seconds and has been running prep for 10 more',
      should:
        'count both against its budget, and nothing against the other side',
      actual: roundFactsOf(spending, caller.actorId, NOW).prepLeft,
      expected:
        budget === 0
          ? []
          : [
              {
                side: 'Affirmative',
                seconds: Math.max(0, budget / 1_000 - 40),
              },
              { side: 'Negative', seconds: budget / 1_000 },
            ],
    });
  });
});

describe('roundTranscriptOf', () => {
  test('lines by speech and seat', () => {
    const line = (
      sequence: number,
      segmentId: string,
      roundParticipantId: string,
      text: string,
      complete = true,
    ) => ({
      id: `u${sequence}`,
      segmentId,
      segmentSequence: 0,
      sequence,
      startOffsetMs: 0,
      roundParticipantId,
      text,
      complete,
      interrupted: false,
    });
    const transcript = roundTranscriptOf({
      contractVersion: 1,
      round: live,
      revision: 3,
      freeze: null,
      streams: [
        {
          segmentId: 's1n6p8r2t4v6x8z1k3b5c7d9',
          roundParticipantId: 'x',
          state: 'complete',
          partialReasons: [],
          gaps: [],
        },
        {
          segmentId: 's2n6p8r2t4v6x8z1k3b5c7d9',
          roundParticipantId: 'x',
          state: 'open',
          partialReasons: [],
          gaps: [],
        },
      ],
      utterances: [
        line(
          0,
          's1n6p8r2t4v6x8z1k3b5c7d9',
          mine,
          'Free transit   raises\nridership.',
        ),
        line(1, 's2n6p8r2t4v6x8z1k3b5c7d9', opponent.id, 'How do you', false),
      ],
    } as unknown as Parameters<typeof roundTranscriptOf>[0]);
    assert({
      given: 'a finished speech and one still being captured',
      should:
        'label each line by speech and seat, never by name, and name the unfinished speech',
      actual: transcript,
      expected: {
        lines: [
          {
            speech: first!.key,
            speaker: 'Affirmative',
            text: 'Free transit raises ridership.',
            complete: true,
          },
          {
            speech: second!.key,
            speaker: 'Negative',
            text: 'How do you',
            complete: false,
          },
        ],
        partial: [second!.key],
      },
    });
  });
});
