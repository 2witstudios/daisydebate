import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  microphoneChip,
  microphoneOpen,
  microphoneSaid,
  seatMicrophone,
} from './seat-microphone';

setupRitewayBun();

describe('seatMicrophone', () => {
  test('the grant until the device reports, then its evidence', () => {
    assert({
      given: 'no media report, then each report, with and without the floor',
      should:
        'read the grant, then the evidence, ignoring a lost connection or a missing track off the floor',
      actual: [
        seatMicrophone(true, null),
        seatMicrophone(false, null),
        seatMicrophone(true, 'published'),
        seatMicrophone(true, 'ill'),
        seatMicrophone(false, 'ill'),
        seatMicrophone(false, 'disconnected'),
        seatMicrophone(false, 'absent'),
        seatMicrophone(true, 'absent'),
        seatMicrophone(false, 'muted'),
      ],
      expected: [
        'permitted',
        'closed',
        'published',
        'ill',
        'closed',
        'closed',
        'closed',
        'absent',
        'muted',
      ],
    });
  });

  test('live is said and tinted only once the microphone publishes', () => {
    const states = [
      'permitted',
      'closed',
      'published',
      'muted',
      'ill',
      'disconnected',
      'failed',
      'absent',
    ] as const;
    assert({
      given: 'every microphone state',
      should: 'call only a publishing microphone live, in words and in tint',
      actual: states.filter(
        (state) =>
          microphoneChip[state][1] ||
          (microphoneSaid[state] ?? '').includes(' live'),
      ),
      expected: ['published'],
    });
    assert({
      given: 'every microphone state',
      should: 'treat a grant and a publishing microphone as open',
      actual: states.filter(microphoneOpen),
      expected: ['permitted', 'published'],
    });
  });
});
