import { instantMs } from '@daisy/clock';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { virtualClock } from '@daisy/clock/testing';
import { createPeerLineWait } from './peer-line';
import { scope } from './bot-scope.test-support';

setupRitewayBun();

/**
 * A wait over a transcript in which the peer's line appears at `landsAtMs`,
 * or in which capture says at `noneAtMs` that the sound held no words.
 */
function waiting(
  landsAtMs: number,
  mode: 'reads' | 'fails' | 'hangs' = 'reads',
  noneAtMs = Infinity,
) {
  const clock = virtualClock();
  const reads: string[] = [];
  const outcomes: string[] = [];
  const wait = createPeerLineWait({
    claim: { scope, token: 'memory-only' },
    readPeerLine: async (_scope, _token, peers, at, since) => {
      reads.push(
        `${peers.join()}@${instantMs(at)}${since === undefined ? '' : ` since ${instantMs(since)}`}`,
      );
      if (mode === 'fails') throw new Error('pool refused');
      if (mode === 'hangs') await new Promise(() => undefined);
      if (clock.nowMs() >= landsAtMs) return 'line';
      return clock.nowMs() >= noneAtMs ? 'none' : 'pending';
    },
    sleep: clock.sleep,
    monotonicNowMs: clock.nowMs,
    observed: (operation, fields) =>
      outcomes.push(`${operation}:${fields.durationMs}:${fields.roundId}`),
  });
  return {
    wait: (
      signal = new AbortController().signal,
      brief = false,
      sinceMs?: number,
    ) =>
      clock.run(
        wait(
          {
            peer: 'peer',
            spokeUntilMs: 100_000,
            brief,
            ...(sinceMs === undefined ? {} : { sinceMs }),
          },
          signal,
        ),
      ),
    reads,
    outcomes,
  };
}

test('a cross-examination answer waits for the peer’s line, up to a cap', async () => {
  const landed = waiting(600);
  assert({
    given:
      'a peer line that reaches the transcript 600 ms after the turn ended',
    should:
      'read for that peer at the instant they last spoke, every 100 ms, until its line is there, say it was heard and trace the wait with its Round',
    actual: [
      await landed.wait(),
      landed.reads[0],
      landed.reads.length,
      landed.outcomes,
    ],
    expected: ['heard', 'peer@100000', 7, ['line.line:600:round']],
  });
  const never = waiting(Infinity);
  const hung = waiting(0, 'hangs');
  assert({
    given: 'a peer line that never arrives, and a transcript read that hangs',
    should:
      'end both waits unheard at four seconds and let the answer go ahead',
    actual: [
      await never.wait(),
      await hung.wait(),
      never.outcomes,
      hung.outcomes,
      hung.reads.length,
    ],
    expected: [
      'unheard',
      'unheard',
      ['line.cap:4000:round'],
      ['line.cap:4000:round'],
      1,
    ],
  });
});

test('a brief turn is waited for less: it may be only a sound', async () => {
  const sound = waiting(Infinity);
  const word = waiting(900);
  assert({
    given:
      'a brief turn with no words in the transcript, and one whose word lands after 900 ms',
    should:
      'call the first unheard after two and a half seconds, and hear the second',
    actual: [
      await sound.wait(undefined, true),
      sound.outcomes,
      await word.wait(undefined, true),
      word.outcomes,
    ],
    expected: [
      'unheard',
      ['line.cap:2500:round'],
      'heard',
      ['line.line:900:round'],
    ],
  });
});

test('a sound capture heard through and wrote no line for is unheard at once', async () => {
  const cough = waiting(Infinity, 'reads', 700);
  const late = waiting(400, 'reads', 700);
  assert({
    given:
      'a brief sound that capture says held no words 700 ms after it ended, and one whose line landed first',
    should:
      'call the first unheard as soon as capture says so, without waiting out the cap, and hear the second',
    actual: [
      await cough.wait(undefined, true),
      cough.outcomes,
      await late.wait(undefined, true),
      late.outcomes,
    ],
    expected: [
      'unheard',
      ['line.none:700:round'],
      'heard',
      ['line.line:400:round'],
    ],
  });
  const run = waiting(300);
  assert({
    given:
      'a brief sound that closes a run of them begun at an earlier instant',
    should: 'read for words from the first of the run on',
    actual: [await run.wait(undefined, true, 98_000), run.reads[0]],
    expected: ['heard', 'peer@100000 since 98000'],
  });
  const turn = waiting(Infinity, 'reads', 1200);
  assert({
    given: 'a whole turn whose last clip held no words',
    should:
      'let the answer go ahead unheard then, rather than at the four-second cap',
    actual: [await turn.wait(), turn.outcomes],
    expected: ['unheard', ['line.none:1200:round']],
  });
});

test('a failing read is asked again; a dropped turn or a failing trace fails nothing', async () => {
  const unread = waiting(Infinity, 'fails');
  await unread.wait();
  const dropped = waiting(Infinity);
  await dropped.wait(AbortSignal.abort());
  assert({
    given: 'reads that are always refused, and a turn already aborted',
    should:
      'keep reading to the cap for the first, and read nothing for the second',
    actual: [unread.outcomes, unread.reads.length > 20, dropped.reads.length],
    expected: [['line.cap:4000:round'], true, 0],
  });
  const clock = virtualClock();
  const wait = createPeerLineWait({
    claim: { scope, token: 'memory-only' },
    readPeerLine: async () => 'line',
    sleep: clock.sleep,
    monotonicNowMs: clock.nowMs,
    observed: () => {
      throw new Error('logger down');
    },
  });
  assert({
    given: 'a trace that throws',
    should: 'still resolve the wait',
    actual: await wait(
      { peer: 'peer', spokeUntilMs: 1, brief: false },
      new AbortController().signal,
    ).then(
      (outcome) => outcome,
      () => 'rejected',
    ),
    expected: 'heard',
  });
});
