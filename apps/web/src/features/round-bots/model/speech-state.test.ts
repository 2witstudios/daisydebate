import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  initialSpeechState,
  nextSpeechState,
  nextSpeechWork,
  openingToHold,
  phraseAt,
  phraseVerdict,
  tailWasCut,
} from './speech-state';
setupRitewayBun();
const rules = { crossEx: false, asks: true, maxAttempts: 3 };
describe('bot speech state', () => {
  test('received work survives a deferral but stale completions cannot revive a replaced turn', () => {
    let state = initialSpeechState(rules);
    const generation = state.generation;
    state = nextSpeechState(state, {
      type: 'language-requested',
      generation,
    }).state;
    state = nextSpeechState(state, {
      type: 'language-received',
      generation,
    }).state;
    assert({
      given: 'a received language answer',
      should: 'settle the same receipt instead of buying another',
      actual: nextSpeechWork(state, { text: 'words' }),
      expected: { type: 'settle-language' },
    });
    state = nextSpeechState(state, { type: 'reset' }).state;
    state = nextSpeechState(state, {
      type: 'language-received',
      generation,
    }).state;
    assert({
      given: 'a completion belonging to the replaced generation',
      should: 'leave the new turn unbought',
      actual: nextSpeechWork(state, { text: 'words' }),
      expected: { type: 'generate' },
    });
  });
  test('a queued tail cut rewinds to the prior paid voice and preserves the failed next phrase', () => {
    let state = initialSpeechState(rules);
    const generation = state.generation;
    for (const index of [0, 1]) {
      state = nextSpeechState(state, {
        type: 'voice-requested',
        generation,
        index,
        lineId: `line${index}`,
      }).state;
      state = nextSpeechState(state, {
        type: 'voice-received',
        generation,
        index,
        durationMs: 600,
      }).state;
      state = nextSpeechState(state, {
        type: 'voice-settled',
        generation,
        index,
      }).state;
    }
    state = nextSpeechState(state, { type: 'phrase-sent', generation }).state;
    state = nextSpeechState(state, { type: 'tail-cut', generation }).state;
    assert({
      given: 'the previous phrase whose queued tail was cut',
      should: 'resume its paid voice under a new line',
      actual: {
        cursor: state.turn.cursor,
        voice: phraseAt(state, 0)?.status,
        line: phraseAt(state, 0)?.lineId,
      },
      expected: { cursor: 0, voice: 'settled', line: null },
    });
    assert({
      given: 'the next phrase already bought before the cut',
      should: 'retain its settled receipt for later',
      actual: phraseAt(state, 1)?.status,
      expected: 'settled',
    });
  });
  test('a voice still settling is awaited before its receipt is retried', () => {
    let state = initialSpeechState(rules);
    const generation = state.generation;
    for (const type of [
      'language-requested',
      'language-received',
      'language-settled',
    ] as const)
      state = nextSpeechState(state, { type, generation }).state;
    state = nextSpeechState(state, {
      type: 'voice-requested',
      generation,
      index: 0,
      lineId: 'line',
    }).state;
    state = nextSpeechState(state, {
      type: 'voice-received',
      generation,
      index: 0,
      durationMs: 500,
    }).state;
    state = nextSpeechState(state, {
      type: 'voice-settling',
      generation,
      index: 0,
    }).state;
    assert({
      given: 'a paid voice whose settlement is still pending',
      should: 'await that attempt instead of settling concurrently',
      actual: nextSpeechWork(state, { text: 'words' }),
      expected: { type: 'await-voice' },
    });
  });
  test('a pause is stopped with the turn it held', () => {
    const exchange = { crossEx: true, asks: true, maxAttempts: 2 };
    let state = initialSpeechState(exchange);
    const apply = (
      event: Extract<
        Parameters<typeof nextSpeechState>[1],
        { type: 'duty' }
      >['event'],
    ) => {
      const next = nextSpeechState(state, {
        type: 'duty',
        event,
        rules: exchange,
      });
      state = next.state;
      return next.effects;
    };
    apply({ type: 'woke' });
    const paused = apply({ type: 'deferred', authorityChanged: false });
    const replaced = apply({
      type: 'peer-turn-ended',
      peer: 'p',
      spokeUntilMs: 1,
      spokeForMs: 800,
    });
    assert({
      given: 'a turn paused after a refusal, then a peer turn that replaces it',
      should: 'arm the pause for the first and stop it for the second',
      actual: [
        paused.includes('retry-soon'),
        paused.includes('stop-pause'),
        replaced.includes('stop-pause'),
      ],
      expected: [true, false, true],
    });
  });
  test('a talk-over hushes the phrase being published, or silences what is queued', () => {
    const exchange = { crossEx: true, asks: true, maxAttempts: 2 };
    const talkedOver = (publishing: boolean) => {
      let state = initialSpeechState(exchange);
      const step = (event: Parameters<typeof nextSpeechState>[1]) => {
        const next = nextSpeechState(state, event);
        state = next.state;
        return next.effects;
      };
      step({ type: 'duty', event: { type: 'woke' }, rules: exchange });
      step({ type: 'work', stage: 'publish' });
      if (publishing) step({ type: 'publishing', active: true });
      return step({
        type: 'duty',
        event: { type: 'peer-spoke', peer: 'p', audible: true, bought: true },
        rules: exchange,
      }).filter((effect) => effect === 'hush' || effect === 'silence');
    };
    assert({
      given:
        'a peer talking over the bot while a phrase is being published, and while only its tail is queued',
      should:
        'stop that phrase alone in the first, and clear the queue in the second',
      actual: [talkedOver(true), talkedOver(false)],
      expected: [['hush'], ['silence']],
    });
  });
  test('a cross-examination turn holds no opening and takes a mostly heard phrase as said', () => {
    const speech = { crossEx: false, asks: true, maxAttempts: 2 };
    const exchange = { crossEx: true, asks: true, maxAttempts: 2 };
    let state = initialSpeechState(speech);
    const generation = state.generation;
    state = nextSpeechState(state, { type: 'work', stage: 'synthesize' }).state;
    for (const index of [0, 1]) {
      state = nextSpeechState(state, {
        type: 'voice-requested',
        generation,
        index,
        lineId: `line${index}`,
      }).state;
      state = nextSpeechState(state, {
        type: 'voice-received',
        generation,
        index,
        durationMs: 600,
      }).state;
    }
    state = nextSpeechState(state, { type: 'opening-begins' }).state;
    assert({
      given: 'a 600 ms opening phrase with the next voice asked for',
      should:
        'hold a speech for that voice, and a cross-examination turn for nothing',
      actual: [openingToHold(state, speech), openingToHold(state, exchange)],
      expected: [1, null],
    });
    const stopped = (played: number) =>
      ({ complete: false, segmentEnded: false, played }) as const;
    assert({
      given:
        'a phrase hushed at 80% and at 40% in cross-examination, at 80% in a speech, and one stopped by anything else',
      should:
        'take the first as said, say the second and third again, and end the run for the last',
      actual: [
        phraseVerdict(stopped(0.8), exchange, true),
        phraseVerdict(stopped(0.4), exchange, true),
        phraseVerdict(stopped(0.8), speech, true),
        phraseVerdict(stopped(0.8), exchange, false),
      ],
      expected: ['said', 'say-again', 'say-again', 'stopped'],
    });
    state = nextSpeechState(state, { type: 'phrase-sent', generation }).state;
    assert({
      given:
        'the phrase before, its queued tail cut with 80% and with 40% of it heard',
      should:
        'step back to say it again only when under three quarters was heard in cross-examination, and always in a speech',
      actual: [
        tailWasCut(state, exchange, () => 0.8),
        tailWasCut(state, exchange, () => 0.4),
        tailWasCut(state, speech, () => 0.8),
        tailWasCut(state, exchange, () => null),
      ],
      expected: [false, true, true, false],
    });
  });
});
