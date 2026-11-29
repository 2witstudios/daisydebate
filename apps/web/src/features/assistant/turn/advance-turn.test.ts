import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { advanceTurn, startTurn } from './advance-turn';
import type { TurnEvent, TurnState } from './turn';

setupRitewayBun();

const budget = { maxSteps: 2, maxCallsPerStep: 2 };
const call = (id: string) => ({ id, name: 'read', input: {} });
const [a, b, c] = [call('a'), call('b'), call('c')];
const asking = (step = 0): TurnState => ({ phase: 'asking', step });
const running = (queue = [a, b], step = 0): TurnState => ({
  phase: 'running',
  step,
  queue,
});
const settled = (pending = false): TurnEvent => ({
  type: 'call-settled',
  pending,
});
/** The effects of a move, each as one short word. */
const brief = (state: TurnState, event: TurnEvent) =>
  advanceTurn(state, event, budget).effects.map((effect) =>
    effect.type === 'end'
      ? `end:${effect.reason}`
      : effect.type === 'ask-model'
        ? 'ask'
        : `${effect.type === 'run-call' ? 'run' : 'hold'}:${effect.call.id}`,
  );

describe('startTurn', () => {
  test('a new turn', () => {
    assert({
      given: 'a turn that begins',
      should: 'ask the model first',
      actual: startTurn(),
      expected: { state: asking(), effects: [{ type: 'ask-model' }] },
    });
  });
});

describe('advanceTurn', () => {
  test('the model answers', () => {
    assert({
      given:
        'an answer with no calls, with two calls, and with one more than a step allows',
      should:
        'end as answered, run the first call, and hold the call past the limit',
      actual: [
        brief(asking(), { type: 'model-answered', calls: [] }),
        brief(asking(), { type: 'model-answered', calls: [a, b] }),
        brief(asking(), { type: 'model-answered', calls: [a, b, c] }),
      ],
      expected: [['end:answered'], ['run:a'], ['hold:c', 'run:a']],
    });
  });

  test('calls settle one at a time', () => {
    assert({
      given:
        'the first of two calls settling, then the last on the first step and on the last step',
      should: 'run the next, ask the model again, and end on the step budget',
      actual: [
        brief(running([a, b]), settled()),
        brief(running([b]), settled()),
        brief(running([b], 1), settled()),
      ],
      expected: [['run:b'], ['ask'], ['end:budget']],
    });
  });

  test('an action for the member', () => {
    assert({
      given: 'a call that left an action, with one call still queued',
      should: 'hold the rest and end awaiting the member',
      actual: brief(running([a, b]), settled(true)),
      expected: ['hold:b', 'end:awaiting-member'],
    });
  });

  test('a stop', () => {
    assert({
      given: 'a cancel while asking, and a deadline with two calls queued',
      should: 'end with that reason, holding every queued call',
      actual: [
        brief(asking(), { type: 'stopped', reason: 'cancelled' }),
        brief(running([a, b]), { type: 'stopped', reason: 'budget' }),
      ],
      expected: [['end:cancelled'], ['hold:a', 'hold:b', 'end:budget']],
    });
  });

  test('the model fails', () => {
    assert({
      given: 'a model failure while asking',
      should: 'end as failed',
      actual: brief(asking(), { type: 'model-failed' }),
      expected: ['end:failed'],
    });
  });

  test('events that do not belong', () => {
    const over: TurnState = { phase: 'ended', reason: 'answered' };
    const moves: readonly (readonly [TurnState, TurnEvent])[] = [
      [over, { type: 'model-answered', calls: [a] }],
      [over, { type: 'stopped', reason: 'cancelled' }],
      [asking(), settled()],
      [running(), { type: 'model-answered', calls: [a] }],
      [running(), { type: 'model-failed' }],
    ];
    assert({
      given:
        'any event after the end, a settle while asking, and a model answer while running',
      should: 'change nothing and do nothing',
      actual: moves.map(([state, event]) => {
        const move = advanceTurn(state, event, budget);
        return move.state === state && move.effects.length === 0;
      }),
      expected: [true, true, true, true, true],
    });
  });

  test('every call is answered once', () => {
    // Walk every path of a three-call answer to its end.
    const answered = (state: TurnState, seen: string[]): string[][] => {
      if (state.phase === 'ended') return [seen];
      const events: TurnEvent[] =
        state.phase === 'asking'
          ? [{ type: 'model-answered', calls: seen.length ? [] : [a, b, c] }]
          : [
              settled(),
              settled(true),
              { type: 'stopped', reason: 'cancelled' },
            ];
      return events.flatMap((event) => {
        const move = advanceTurn(state, event, budget);
        const settledNow =
          event.type === 'call-settled' && state.phase === 'running'
            ? [state.queue[0]!.id]
            : [];
        const held = move.effects.flatMap((effect) =>
          effect.type === 'hold-call' ? [effect.call.id] : [],
        );
        return answered(move.state, [...seen, ...settledNow, ...held]);
      });
    };
    const first = advanceTurn(
      asking(),
      { type: 'model-answered', calls: [a, b, c] },
      budget,
    );
    const paths = answered(first.state, ['c']);
    assert({
      given: 'every way a three-call step can go',
      should: 'answer each call exactly once on every path',
      actual: paths.every((path) => [...path].sort().join() === 'a,b,c'),
      expected: true,
    });
  });
});
