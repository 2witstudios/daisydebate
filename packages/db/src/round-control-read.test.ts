import { instantMs } from '@daisy/clock';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { roundControlOf } from './round-control-read';
setupRitewayBun();

const LAUNCH = instantMs('2026-11-30T10:00:00.000Z');
const at = (seconds: number) => LAUNCH + seconds * 1_000;
const iso = (seconds: number) => new Date(at(seconds)).toISOString();
const read = (over: Partial<Parameters<typeof roundControlOf>[0]> = {}) => ({
  nowMs: at(100),
  governedUntilMs: at(104.5),
  lapsedFromMs: null,
  lapsedToMs: null,
  ...over,
});

test('what web’s governance means for one Round (LAUNCH-8.1)', () => {
  assert({
    given: 'no governance row',
    should: 'report no web ever governed, and no hold to begin',
    actual: roundControlOf(null, LAUNCH),
    expected: {
      control: { governedUntil: null, lastLapse: null },
      mayHold: false,
    },
  });
  assert({
    given: 'web renewing as ever',
    should: 'report the instant, with no hold in sight',
    actual: roundControlOf(read(), LAUNCH),
    expected: {
      control: { governedUntil: iso(104.5), lastLapse: null },
      mayHold: false,
    },
  });
  assert({
    given: 'governance that ran out before the Round launched',
    should: 'report that no web governed this Round',
    actual: roundControlOf(
      read({ governedUntilMs: at(-60), nowMs: at(100) }),
      LAUNCH,
    ).control.governedUntil,
    expected: null,
  });
  assert({
    given: 'governance within 2 s of running out',
    should: 'read the confirmed audio, since a step may find it lapsed',
    actual: roundControlOf(read({ governedUntilMs: at(101.5) }), LAUNCH)
      .mayHold,
    expected: true,
  });
  assert({
    given: 'a lapse web came back from, after the launch',
    should: 'report it, and read the confirmed audio',
    actual: roundControlOf(
      read({ lapsedFromMs: at(40), lapsedToMs: at(70) }),
      LAUNCH,
    ),
    expected: {
      control: {
        governedUntil: iso(104.5),
        lastLapse: { from: iso(40), to: iso(70) },
      },
      mayHold: true,
    },
  });
  assert({
    given: 'a lapse that began before the launch',
    should: 'not report it as this Round’s',
    actual: roundControlOf(
      read({ lapsedFromMs: at(-40), lapsedToMs: at(-10) }),
      LAUNCH,
    ).control.lastLapse,
    expected: null,
  });
});
