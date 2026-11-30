import { instantMs } from '@daisy/clock';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { roundLapsesOf } from './round-control-read';
setupRitewayBun();

const LAUNCH = instantMs('2026-11-30T10:00:00.000Z');
const at = (seconds: number) => LAUNCH + seconds * 1_000;
const iso = (seconds: number) => new Date(at(seconds)).toISOString();
const round = { launchedAtMs: LAUNCH, heldUntilMs: Number.NEGATIVE_INFINITY };
const read = (
  over: Partial<NonNullable<Parameters<typeof roundLapsesOf>[0]>> = {},
) => ({
  nowMs: at(100),
  governedUntilMs: at(104.5),
  lapses: [],
  ...over,
});

test('what web’s governance means for one Round, by the database’s own clock (LAUNCH-8.1)', () => {
  assert({
    given: 'no governance row, or web renewing as ever',
    should: 'report no lapse',
    actual: [roundLapsesOf(null, round), roundLapsesOf(read(), round)],
    expected: [[], []],
  });
  assert({
    given: 'governance run out 2 s before the read',
    should:
      'report a lapse in progress from that instant, which may hold the Round',
    actual: roundLapsesOf(read({ governedUntilMs: at(98) }), round),
    expected: [{ from: iso(98), to: null, mayHold: true }],
  });
  assert({
    given: 'governance that ran out before the Round launched',
    should: 'report no lapse: no web governed this Round',
    actual: roundLapsesOf(read({ governedUntilMs: at(-60) }), round),
    expected: [],
  });
  assert({
    given:
      'two lapses web came back from after the launch, read out of order, and one before it',
    should: 'report the two, oldest first',
    actual: roundLapsesOf(
      read({
        lapses: [
          { fromMs: at(80), toMs: at(90) },
          { fromMs: at(-40), toMs: at(-10) },
          { fromMs: at(40), toMs: at(70) },
        ],
      }),
      round,
    ),
    expected: [
      { from: iso(40), to: iso(70), mayHold: true },
      { from: iso(80), to: iso(90), mayHold: true },
    ],
  });
  assert({
    given: 'a Round whose last finished hold ended at 75 s',
    should:
      'need no audio for the lapse that hold spans, only for the one after it (/code-review nit)',
    actual: roundLapsesOf(
      read({
        lapses: [
          { fromMs: at(40), toMs: at(70) },
          { fromMs: at(80), toMs: at(90) },
        ],
      }),
      { launchedAtMs: LAUNCH, heldUntilMs: at(75) },
    ).map((lapse) => lapse.mayHold),
    expected: [false, true],
  });
});
