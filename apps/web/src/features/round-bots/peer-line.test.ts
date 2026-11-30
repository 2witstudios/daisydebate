import { instantMs } from '@daisy/clock';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { virtualClock } from '@daisy/clock/testing';
import { createPeerLineWait } from './peer-line';
import { scope } from './bot-scope.test-support';

setupRitewayBun();

/** A wait over a transcript in which the peer's line appears at `landsAtMs`. */
function waiting(
  landsAtMs: number,
  mode: 'reads' | 'fails' | 'hangs' = 'reads',
) {
  const clock = virtualClock();
  const reads: string[] = [];
  const outcomes: string[] = [];
  const wait = createPeerLineWait({
    claim: { scope, token: 'memory-only' },
    readPeerLine: async (_scope, _token, peers, since) => {
      reads.push(`${peers.join()}@${instantMs(since)}`);
      if (mode === 'fails') throw new Error('pool refused');
      if (mode === 'hangs') await new Promise(() => undefined);
      return clock.nowMs() >= landsAtMs;
    },
    sleep: clock.sleep,
    monotonicNowMs: clock.nowMs,
    observed: (operation, fields) =>
      outcomes.push(`${operation}:${fields.durationMs}:${fields.roundId}`),
  });
  return {
    wait: (signal = new AbortController().signal) =>
      clock.run(wait({ peer: 'peer', spokeUntilMs: 100_000 }, signal)),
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

test('a brief turn is waited for as long as any: its word may land late', async () => {
  const sound = waiting(Infinity);
  const word = waiting(3200);
  assert({
    given:
      'a brief turn with no words in the transcript, and one whose word lands after 3.2 s',
    should:
      'call the first unheard after four seconds, and hear the second rather than take it for a sound',
    actual: [
      await sound.wait(),
      sound.outcomes,
      await word.wait(),
      word.outcomes,
    ],
    expected: [
      'unheard',
      ['line.cap:4000:round'],
      'heard',
      ['line.line:3200:round'],
    ],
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
    readPeerLine: async () => true,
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
      { peer: 'peer', spokeUntilMs: 1 },
      new AbortController().signal,
    ).then(
      (outcome) => outcome,
      () => 'rejected',
    ),
    expected: 'heard',
  });
});
