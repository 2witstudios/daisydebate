import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import type { ObservedRound } from '../round-runtime/observed-round';
import { spectatorClockSaid } from './clock-said';

setupRitewayBun();

const watched = (
  clock: ObservedRound['clock'],
  next = true,
): ObservedRound => ({
  stage: clock?.kind === 'countdown' ? 'countdown' : 'speech',
  clock,
  seats: [],
  speeches: [
    {
      key: '1AC',
      label: 'Affirmative constructive',
      lead: null,
      tone: 'sky',
      kind: 'speech',
      durationMs: 360_000,
      state: next ? 'next' : 'upcoming',
    },
  ],
  prepMs: null,
  judge: null,
});

describe('spectatorClockSaid (ISSUE-1581)', () => {
  test('a countdown says the speech it leads to, never its marks', () => {
    assert({
      given: 'the countdown at 30 seconds and at its end',
      should: 'say the speech about to start, the same words both times',
      actual: [
        spectatorClockSaid(
          watched({
            kind: 'countdown',
            label: 'Starts in',
            remainingMs: 30_000,
          }),
        ),
        spectatorClockSaid(
          watched({ kind: 'countdown', label: 'Starts in', remainingMs: 0 }),
        ),
      ],
      expected: [
        '1AC · Affirmative constructive is about to start.',
        '1AC · Affirmative constructive is about to start.',
      ],
    });
  });

  test('a speech clock keeps its marks', () => {
    assert({
      given: 'a speech with 30 seconds left',
      should: 'name the clock and the mark',
      actual: spectatorClockSaid(
        watched({
          kind: 'speech',
          label: '1AC · Affirmative constructive',
          remainingMs: 30_000,
        }),
      ),
      expected: '1AC · Affirmative constructive: 30 seconds left',
    });
  });
});
