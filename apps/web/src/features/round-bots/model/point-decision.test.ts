import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  answerDueAtMs,
  pointAnswer,
  pointQuota,
  type PointPolicy,
} from './point-decision';

setupRitewayBun();

const policy: PointPolicy = {
  maxDurationMs: 15_000,
  protectedStartMs: 60_000,
  protectedEndMs: 60_000,
  requestLapseMs: 10_000,
};
const offer = (participantId: string, requestedAtMs: number) => ({
  participantId,
  requestedAtMs,
});
/** A 6:00 speech due at 360 s, answered at 120 s with two offers standing. */
const base = {
  offers: [offer('a', 118_000), offer('b', 119_000)],
  nowMs: 120_000,
  policy,
  speechMs: 360_000,
  dueAtMs: 360_000,
  taken: [] as readonly (number | null)[],
};
const accept = (requesterParticipantId: string) => ({
  kind: 'accept' as const,
  requesterParticipantId,
});
const decline = { kind: 'decline' as const };

describe('pointAnswer (BOTI-2)', () => {
  test('under quota, rested, with room for a whole point', () => {
    assert({
      given: 'two offers standing in their total order and no point taken yet',
      should: 'accept the earliest',
      actual: pointAnswer(base),
      expected: accept('a'),
    });
  });

  test('the quota', () => {
    assert({
      given: 'a 6:00 speech whose one point was taken long ago',
      should: 'decline every offer',
      actual: pointAnswer({ ...base, nowMs: 200_000, taken: [100_000] }),
      expected: decline,
    });
    assert({
      given: 'a 7:00 speech with one point taken more than a minute ago',
      should: 'accept a second',
      actual: pointAnswer({
        ...base,
        speechMs: 420_000,
        dueAtMs: 420_000,
        nowMs: 200_000,
        taken: [100_000],
      }),
      expected: accept('a'),
    });
    assert({
      given: 'a 7:00 speech with two points taken',
      should: 'decline',
      actual: pointAnswer({
        ...base,
        speechMs: 420_000,
        dueAtMs: 420_000,
        nowMs: 300_000,
        taken: [100_000, 200_000],
      }),
      expected: decline,
    });
    assert({
      given: 'speeches just short of and exactly at 7:00',
      should: 'take one point and two',
      actual: [pointQuota(419_999), pointQuota(420_000)],
      expected: [1, 2],
    });
  });

  test('the minute between points', () => {
    const long = { ...base, speechMs: 480_000, dueAtMs: 480_000 };
    assert({
      given: 'a point that ended 59.999 s and exactly 60 s ago, under quota',
      should: 'decline the first and accept the second',
      actual: [
        pointAnswer({ ...long, nowMs: 159_999, taken: [100_000] }),
        pointAnswer({ ...long, nowMs: 160_000, taken: [100_000] }),
      ],
      expected: [decline, accept('a')],
    });
    assert({
      given: 'a point still held',
      should: 'decline',
      actual: pointAnswer({ ...long, taken: [null] }),
      expected: decline,
    });
  });

  test('the unprotected time left', () => {
    assert({
      given:
        'exactly a whole point and 1 ms less of unprotected time left before the protected end',
      should: 'accept the first and decline the second',
      actual: [
        pointAnswer({ ...base, nowMs: 285_000 }),
        pointAnswer({ ...base, nowMs: 285_001 }),
      ],
      expected: [accept('a'), decline],
    });
  });

  test('nothing standing', () => {
    assert({
      given: 'no offer',
      should: 'answer nothing',
      actual: pointAnswer({ ...base, offers: [] }),
      expected: null,
    });
  });
});

describe('answerDueAtMs (BOTI-2)', () => {
  test('one second before the earliest lapse', () => {
    assert({
      given: 'offers asked at 118 s and 119 s with a 10 s lapse',
      should: 'answer by 127 s at the latest',
      actual: answerDueAtMs(base.offers, policy, base.dueAtMs),
      expected: 127_000,
    });
    assert({
      given: 'an offer whose lapse falls past the protected end',
      should: 'answer a second before the protected end instead',
      actual: answerDueAtMs([offer('a', 295_000)], policy, 360_000),
      expected: 299_000,
    });
    assert({
      given: 'nothing standing',
      should: 'have nothing to answer by',
      actual: answerDueAtMs([], policy, base.dueAtMs),
      expected: null,
    });
  });
});
