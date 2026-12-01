import { assert, setupRitewayBun, test } from 'riteway/bun';
import { speechPointLines } from './speech-points';

setupRitewayBun();

test('a judge reads each speech’s points of information offered and taken (INTJ-11)', () => {
  const rules = {
    segments: [
      { key: 'PM', label: 'Prime Minister' },
      { key: 'LO', label: 'Leader of the Opposition' },
    ],
  } as never;
  assert({
    given:
      'one point offered and taken in the PM, and three offered, two taken, in the LO',
    should:
      'name each speech with its counts, and nothing for an unknown speech',
    actual: speechPointLines(rules, [
      { sequence: 0, offered: 1, taken: 1 },
      { sequence: 1, offered: 3, taken: 2 },
      { sequence: 7, offered: 1, taken: 0 },
    ]),
    expected: [
      'Prime Minister (PM): 1 point offered, 1 taken',
      'Leader of the Opposition (LO): 3 points offered, 2 taken',
    ],
  });
});
