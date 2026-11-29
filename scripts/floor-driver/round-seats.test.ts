import { assert, setupRitewayBun, test } from 'riteway/bun';
import { instantMs } from '@daisy/clock';
import { affirmativeSide, negativeSide, sideSeat } from '@daisy/protocol/seats';
import { nextGrantDueAtMs, speakerOf, stuckRoomOf } from './round-seats';

setupRitewayBun();

const speech = (side: typeof affirmativeSide | typeof negativeSide) => ({
  speak: { rights: 'one' as const, seat: sideSeat(side) },
});
/** Two members: Ada claimed the Affirmative placement, Ben the Negative. */
const ada = { actorId: 'a'.repeat(24), placement: affirmativeSide };
const ben = { actorId: 'b'.repeat(24), placement: negativeSide };
const roundOf = (coin: 'kept' | 'swapped') => ({
  rules: { segments: [speech(affirmativeSide), speech(negativeSide)] },
  participants: [
    {
      id: 'p'.repeat(24),
      actorId: ada.actorId,
      seat: sideSeat(coin === 'kept' ? affirmativeSide : negativeSide),
    },
    {
      id: 'q'.repeat(24),
      actorId: ben.actorId,
      seat: sideSeat(coin === 'kept' ? negativeSide : affirmativeSide),
    },
  ],
});

test('the speaker is the member seated at the lead, whatever placement they claimed', () => {
  assert({
    given: 'a Round whose coin kept the sides, at the first speech',
    should: 'name Ada, who claimed and argues Affirmative, with her seat',
    actual: speakerOf(roundOf('kept'), 0, [ada, ben]),
    expected: { member: ada, participantId: 'p'.repeat(24) },
  });
  assert({
    given:
      'a Round whose coin swapped the sides (ADR 0145), at the first speech',
    should:
      'name Ben, who claimed Negative but argues Affirmative, with his own seat',
    actual: speakerOf(roundOf('swapped'), 0, [ada, ben]),
    expected: { member: ben, participantId: 'q'.repeat(24) },
  });
  assert({
    given: 'the swapped Round at the second speech',
    should: 'name Ada, so her yield carries her own participant id',
    actual: speakerOf(roundOf('swapped'), 1, [ada, ben]),
    expected: { member: ada, participantId: 'p'.repeat(24) },
  });
  assert({
    given: 'a sequence past the format',
    should: 'name nobody',
    actual: speakerOf(roundOf('kept'), 2, [ada, ben]),
    expected: null,
  });
});

const endedRound = (countdownMs: number) => ({
  startedAt: '2026-11-29T12:00:00.000Z',
  rules: {
    countdownMs,
    segments: [speech(affirmativeSide), speech(negativeSide)],
  },
  checkpoint: null,
  segments: [
    {
      startedAt: '2026-11-29T12:00:01.000Z',
      endedAt: '2026-11-29T12:00:05.000Z',
      durationMs: 240_000,
      returnedMs: 0,
    },
  ],
});
const endedAtMs = instantMs('2026-11-29T12:00:05.000Z');

test("the next grant is due at the engine's own boundary, not the clock's start", () => {
  assert({
    given: "a speech yielded with the format's 10 s countdown",
    should: 'be due one microphone lead (1.2 s) before the next clock starts',
    actual: nextGrantDueAtMs(endedRound(10_000)),
    expected: endedAtMs + 10_000 - 1_200,
  });
  assert({
    given: 'a countdown shorter than the microphone lead',
    should: 'be due at the yield itself: the microphone opens on the commit',
    actual: nextGrantDueAtMs(endedRound(1_000)),
    expected: endedAtMs,
  });
  assert({
    given: 'no countdown',
    should: 'be due at the yield',
    actual: nextGrantDueAtMs(endedRound(0)),
    expected: endedAtMs,
  });
});

test('a claim refused by a Room still assembling names that Room to leave', () => {
  const refusal = (phase: string) => ({
    refusal: 'active-room',
    activeRoom: { id: 'r'.repeat(24), phase, role: 'host', seated: true },
  });
  assert({
    given: 'an active-room refusal by a Room assembling or ready',
    should: 'name it: a failed start left the member seated there',
    actual: [stuckRoomOf(refusal('assembling')), stuckRoomOf(refusal('ready'))],
    expected: ['r'.repeat(24), 'r'.repeat(24)],
  });
  assert({
    given: 'an active-room refusal by a live Room, or another refusal',
    should: 'name none: a live Round is settled by forfeit, not left',
    actual: [
      stuckRoomOf(refusal('live')),
      stuckRoomOf({ refusal: 'illegal-command' }),
      stuckRoomOf(null),
    ],
    expected: [null, null, null],
  });
});
