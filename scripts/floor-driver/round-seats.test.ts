import { assert, setupRitewayBun, test } from 'riteway/bun';
import { instantMs } from '@daisy/clock';
import { affirmativeSide, negativeSide, sideSeat } from '@daisy/protocol/seats';
import {
  heldBy,
  nextGrantDueAtMs,
  speakerOf,
  yieldOutcome,
} from './round-seats';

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

test('a claim refused active-room names what holds the member', () => {
  const roomId = 'r'.repeat(24);
  const roundId = 'u'.repeat(24);
  const refusal = (phase: 'assembling' | 'ready' | 'live') => ({
    refusal: 'active-room',
    activeRoom: {
      version: 1,
      id: roomId,
      title: 'Floor load',
      phase,
      role: 'host',
      seated: true,
      href: phase === 'live' ? `/rounds/${roundId}/room` : `/rooms/${roomId}`,
    },
  });
  assert({
    given: 'a Room an earlier failed start left assembling or ready',
    should: 'name the Room, whose seat the member leaves',
    actual: [heldBy(refusal('assembling')), heldBy(refusal('ready'))],
    expected: [
      { kind: 'room', roomId },
      { kind: 'room', roomId },
    ],
  });
  assert({
    given: 'a live Round an earlier settle could not forfeit',
    should: 'name the Round, which the member forfeits',
    actual: heldBy(refusal('live')),
    expected: { kind: 'round', roundId },
  });
  assert({
    given: 'another refusal, a malformed one, or none',
    should: 'name nothing',
    actual: [
      heldBy({ refusal: 'illegal-command' }),
      heldBy({ refusal: 'active-room', activeRoom: { id: roomId } }),
      heldBy(null),
    ],
    expected: [null, null, null],
  });
});

test('a yield whose answer was refused is pressed again, measured or let pass', () => {
  const ended = '2026-11-29T12:00:09.000Z';
  const round = (
    ...segments: { sequence: number; endedAt: string | null }[]
  ) => ({
    segments,
  });
  assert({
    given: 'the speech the yield named, ended and still the latest',
    should: 'measure it: the session replayed a press that committed',
    actual: yieldOutcome(
      round({ sequence: 0, endedAt: ended }, { sequence: 1, endedAt: ended }),
      1,
    ),
    expected: 'landed',
  });
  assert({
    given:
      'that speech ended, and the next already open by the time of the read',
    should: 'measure nothing: the boundary passed unwatched, so it is let pass',
    actual: yieldOutcome(
      round({ sequence: 1, endedAt: ended }, { sequence: 2, endedAt: null }),
      1,
    ),
    expected: 'passed',
  });
  assert({
    given: 'that speech still open',
    should: 'press again',
    actual: yieldOutcome(round({ sequence: 1, endedAt: null }), 1),
    expected: 'press-again',
  });
});
