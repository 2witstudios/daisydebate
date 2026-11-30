import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import type { FloorView } from './floor-view';
import { offerInstants } from './offer-instants';
import {
  OFFER_GRACE_MS,
  PREPARE_LEAD_MS,
  REPLY_WAIT_MS,
  holdsSpeech,
  initialPointPart,
  nextPointPart,
  offerWindow,
  replyToSay,
  type PointEffect,
  type PointEvent,
  type PointPart,
  type PointRules,
} from './point-part';

setupRitewayBun();

const policy = {
  maxDurationMs: 15_000,
  protectedStartMs: 60_000,
  protectedEndMs: 60_000,
  requestLapseMs: 10_000,
};
/** A 6:00 speech from 0 to 360 s: offers are taken from 60 s to 300 s. */
const view = (over: Partial<FloorView> = {}): FloorView => ({
  version: 5,
  nowMs: 0,
  segment: { durationMs: 360_000, dueAtMs: 360_000 },
  interjection: { phase: 'none' },
  cooldowns: [],
  commands: [],
  points: [],
  ...over,
});
const owner: PointRules = {
  roundId: 'round',
  sequence: 2,
  self: 'bot',
  role: 'owner',
  allies: [],
  seatOrder: ['bot', 'a', 'b'],
  policy,
  speechMs: 360_000,
  ownLinesEndedAtMs: [],
};
const opponentRules: PointRules = {
  ...owner,
  role: 'opponent',
  allies: ['mate'],
  seatOrder: ['speaker', 'bot', 'mate'],
};
const [first, second] = offerInstants(
  { roundId: 'round', sequence: 2, participantId: 'bot' },
  offerWindow(view(), policy),
);

/** Runs events from a part, reading each view after the last one read. */
const run = (
  rules: PointRules,
  events: readonly (PointEvent | FloorView)[],
  from: { readonly part: PointPart; readonly last: FloorView | null } = {
    part: initialPointPart(rules),
    last: null,
  },
) => {
  let { part, last } = from;
  const effects: PointEffect[] = [];
  for (const entry of events) {
    const event: PointEvent =
      'version' in entry ? { type: 'read', before: last, view: entry } : entry;
    const step = nextPointPart(part, event, rules, last);
    if (event.type === 'read') last = event.view;
    part = step.part;
    effects.push(...step.effects);
  }
  return { part, effects, last };
};
const presses = (effects: readonly PointEffect[]) =>
  effects.flatMap((effect) =>
    effect.kind === 'press' ? [effect.press.type] : [],
  );
const offered = (
  participantId: string,
  requestedAtMs: number,
): FloorView['interjection'] => ({
  phase: 'requested',
  requests: [{ participantId, requestedAtMs }],
});
const heldBy = (
  holderParticipantId: string,
  grantedAtMs: number,
  point = true,
): FloorView['interjection'] => ({
  phase: 'speaking',
  holderParticipantId,
  grantedAtMs,
  point,
});

describe('a bot speaker’s points (BOTI-1, BOTI-2, BOTI-3)', () => {
  test('answering at the sentence boundary', () => {
    const standing = view({
      nowMs: 120_000,
      interjection: offered('a', 119_000),
    });
    assert({
      given: 'an offer read mid-sentence, then the sentence ending',
      should:
        'wait for the boundary (or the lapse), then grant the offer through one press',
      actual: (({ part, effects }) => ({ part, effects }))(
        run(owner, [standing, { type: 'boundary', nowMs: 121_000 }]),
      ),
      expected: {
        part: {
          role: 'owner',
          phase: 'answering',
          version: 5,
          granting: true,
          answer: 'pending',
        },
        effects: [
          { kind: 'wake-at', atMs: 128_000 },
          {
            kind: 'press',
            press: { type: 'grant_floor', requesterParticipantId: 'a' },
            expectedVersion: 5,
          },
        ],
      },
    });
    assert({
      given: 'an offer standing and no sentence ending before its lapse',
      should: 'answer one second before it lapses',
      actual: presses(
        run(owner, [standing, { type: 'due', nowMs: 128_000 }]).effects,
      ),
      expected: ['grant_floor'],
    });
    assert({
      given: 'an offer to a speaker whose one point this speech is spent',
      should: 'decline every offer',
      actual: presses(
        run(owner, [
          view({
            nowMs: 200_000,
            interjection: offered('a', 199_000),
            points: [
              { participantId: 'b', startedAtMs: 90_000, endedAtMs: 105_000 },
            ],
          }),
          { type: 'boundary', nowMs: 200_500 },
        ]).effects,
      ),
      expected: ['decline_requests'],
    });
  });

  test('every press is decided from the stored Round (DEC-538)', () => {
    const standing = view({
      nowMs: 120_000,
      interjection: offered('a', 119_000),
    });
    const pressed = run(owner, [
      standing,
      { type: 'boundary', nowMs: 121_000 },
    ]);
    const committed = run(
      owner,
      [
        { type: 'answered', outcome: 'unknown' },
        view({
          version: 6,
          nowMs: 121_400,
          interjection: heldBy('a', 121_000),
        }),
        { type: 'boundary', nowMs: 122_000 },
      ],
      pressed,
    );
    assert({
      given:
        'a grant whose answer was lost after it committed, and the next read of the stored Round',
      should: 'never press again: the Round shows the point held',
      actual: presses(committed.effects),
      expected: [],
    });
    const lost = run(
      owner,
      [
        { type: 'answered', outcome: 'unknown' },
        view({ nowMs: 121_400, interjection: offered('a', 119_000) }),
        { type: 'boundary', nowMs: 122_000 },
      ],
      pressed,
    );
    assert({
      given: 'a grant submitted but never committed, and the next read',
      should: 'decide afresh from the stored Round and press once',
      actual: presses(lost.effects),
      expected: ['grant_floor'],
    });
    const refused = run(
      owner,
      [
        { type: 'answered', outcome: 'refused' },
        view({ nowMs: 121_400, interjection: offered('a', 119_000) }),
        { type: 'boundary', nowMs: 122_000 },
        view({
          version: 7,
          nowMs: 122_400,
          interjection: offered('b', 122_100),
        }),
        { type: 'boundary', nowMs: 123_000 },
      ],
      pressed,
    );
    assert({
      given: 'a refused grant, then the Round unchanged, then the Round moved',
      should: 'never retry the refused decision, and decide the new one',
      actual: refused.effects.flatMap((effect) =>
        effect.kind === 'press' ? [effect.expectedVersion] : [],
      ),
      expected: [7],
    });
  });

  test('a grant holds the speech from the boundary it was given at', () => {
    const standing = view({
      nowMs: 120_000,
      interjection: offered('a', 119_000),
    });
    const granting = run(owner, [
      standing,
      { type: 'boundary', nowMs: 121_000 },
    ]);
    const stale = run(
      owner,
      [{ type: 'answered', outcome: 'committed' }, standing],
      granting,
    );
    assert({
      given:
        'a grant pressed at a sentence boundary, its commit answered, and a read not yet past it',
      should: 'keep the speech held, pressing nothing more',
      actual: {
        held: [holdsSpeech(granting.part), holdsSpeech(stale.part)],
        presses: presses(stale.effects),
      },
      expected: { held: [true, true], presses: [] },
    });
  });

  test('after its speech is said, it declines every offer (BOTI-2)', () => {
    const standing = view({
      nowMs: 200_000,
      interjection: offered('a', 199_000),
    });
    const said = run(owner, [standing, { type: 'speech-done' }]);
    const later = run(
      owner,
      [
        { type: 'answered', outcome: 'committed' },
        view({
          version: 5,
          nowMs: 200_200,
          interjection: offered('a', 199_000),
        }),
        view({
          version: 7,
          nowMs: 230_000,
          interjection: offered('b', 229_000),
        }),
        { type: 'answered', outcome: 'committed' },
        view({
          version: 8,
          nowMs: 230_300,
          interjection: heldBy('b', 230_100),
        }),
      ],
      said,
    );
    assert({
      given:
        'an offer standing when its last phrase was said, a later offer, then a point someone else granted',
      should:
        'decline each offer once, at once, never take or yield to a point, and never hold a speech it no longer has',
      actual: {
        presses: [...presses(said.effects), ...presses(later.effects)],
        holds: holdsSpeech(later.part),
        part: later.part.role === 'owner' ? later.part.phase : null,
      },
      expected: {
        presses: ['decline_requests', 'decline_requests'],
        holds: false,
        part: 'done',
      },
    });
    assert({
      given: 'its speech said with nothing standing',
      should: 'press nothing',
      actual: presses(
        run(owner, [view({ nowMs: 300_000 }), { type: 'speech-done' }]).effects,
      ),
      expected: [],
    });
  });

  test('a bench question or a raised hand is not a point', () => {
    const bench = run(owner, [
      view({
        version: 6,
        nowMs: 121_400,
        interjection: heldBy('judge', 121_000, false),
      }),
    ]);
    assert({
      given:
        'a judge holding the floor with a bench question in the bot’s speech',
      should: 'not yield, prepare a reply or hold the speech',
      actual: {
        effects: bench.effects,
        holds: holdsSpeech(bench.part),
        part: bench.part,
      },
      expected: {
        effects: [],
        holds: false,
        part: { role: 'owner', phase: 'speaking', answeredAt: null },
      },
    });
  });

  test('a reply that fails while the point holds the floor', () => {
    const failed = run(owner, [
      view({ version: 6, nowMs: 121_400, interjection: heldBy('a', 121_000) }),
      { type: 'line-failed' },
      view({ version: 7, nowMs: 136_000 }),
    ]);
    assert({
      given:
        'the reply failing to prepare during the point, then the point ending',
      should: 'say "Thank you." at once, not 1.5 s later',
      actual: { say: replyToSay(failed.part), holds: holdsSpeech(failed.part) },
      expected: { say: 'thanks', holds: false },
    });
  });

  test('yielding to a point, then replying and resuming', () => {
    const granted = run(owner, [
      view({ version: 6, nowMs: 121_400, interjection: heldBy('a', 121_000) }),
    ]);
    assert({
      given: 'a point granted to a peer',
      should: 'hold the speech and prepare its reply',
      actual: {
        holds: holdsSpeech(granted.part),
        effects: granted.effects,
      },
      expected: {
        holds: true,
        effects: [{ kind: 'prepare-reply', holder: 'a' }],
      },
    });
    const ended = run(
      owner,
      [
        { type: 'line-ready' },
        view({
          version: 7,
          nowMs: 136_000,
          points: [
            { participantId: 'a', startedAtMs: 121_000, endedAtMs: 136_000 },
          ],
        }),
      ],
      granted,
    );
    assert({
      given: 'the reply in hand when the point ends',
      should: 'say the reply at the boundary, then resume',
      actual: {
        say: replyToSay(ended.part),
        after: run(owner, [{ type: 'line-said' }], ended).part,
      },
      expected: {
        say: 'reply',
        after: { role: 'owner', phase: 'speaking', answeredAt: null },
      },
    });
    const late = run(
      owner,
      [
        view({ version: 7, nowMs: 136_000 }),
        { type: 'due', nowMs: 136_000 + REPLY_WAIT_MS - 1 },
      ],
      granted,
    );
    const fallback = run(
      owner,
      [{ type: 'due', nowMs: 136_000 + REPLY_WAIT_MS }],
      late,
    );
    assert({
      given: 'a reply not ready 1.5 s after the point ended',
      should: 'stay held until then, then say "Thank you." instead',
      actual: {
        heldBefore: holdsSpeech(late.part),
        say: replyToSay(fallback.part),
        effects: fallback.effects,
      },
      expected: {
        heldBefore: true,
        say: 'thanks',
        effects: [{ kind: 'drop-line' }],
      },
    });
  });
});

describe('a restarted bot speaker’s points (BOTI-5)', () => {
  const restarted = { ...owner, ownLinesEndedAtMs: [100_000] };
  test('it holds until it has read the stored Round', () => {
    assert({
      given: 'a speaker restarted after lines of its speech, before any read',
      should: 'start answering, holding its speech until the first read',
      actual: {
        part: initialPointPart(restarted),
        holds: holdsSpeech(initialPointPart(restarted)),
      },
      expected: {
        part: {
          role: 'owner',
          phase: 'answering',
          version: 0,
          granting: true,
          answer: 'unknown',
        },
        holds: true,
      },
    });
  });

  test('restarted mid point', () => {
    const read = run(restarted, [
      view({ version: 6, nowMs: 125_000, interjection: heldBy('a', 121_000) }),
    ]);
    const ended = run(
      restarted,
      [{ type: 'line-ready' }, view({ version: 7, nowMs: 136_000 })],
      read,
    );
    assert({
      given:
        'its first read showing a point held, then the point ending with the reply ready',
      should: 'yield and prepare its reply, then say it before it continues',
      actual: {
        yielded: read.effects,
        holds: holdsSpeech(read.part),
        say: replyToSay(ended.part),
      },
      expected: {
        yielded: [{ kind: 'prepare-reply', holder: 'a' }],
        holds: true,
        say: 'reply',
      },
    });
    assert({
      given: 'its first read showing nothing held',
      should: 'resume speaking',
      actual: run(restarted, [view({ nowMs: 125_000 })]).part,
      expected: { role: 'owner', phase: 'speaking', answeredAt: null },
    });
  });
});

describe('a bot opponent’s points (BOTI-4, BOTI-5)', () => {
  test('its instants lie in the window, replayable from the stored Round', () => {
    assert({
      given: 'a window from 60 s to 300 s',
      should:
        'place one instant in its 20–40 % and one in its 60–80 %, the same every time',
      actual: {
        first: first >= 108_000 && first <= 156_000,
        second: second >= 204_000 && second <= 252_000,
        again: offerInstants(
          { roundId: 'round', sequence: 2, participantId: 'bot' },
          offerWindow(view(), policy),
        ),
      },
      expected: { first: true, second: true, again: [first, second] },
    });
  });

  test('a voiced question is offered at its instant', () => {
    const prepared = run(opponentRules, [
      view({ nowMs: first - PREPARE_LEAD_MS }),
      { type: 'line-ready' },
      { type: 'due', nowMs: first },
    ]);
    assert({
      given:
        'the instant ten seconds away, the question voiced, and the instant',
      should: 'prepare the question first and offer only once it is in hand',
      actual: {
        prepared: prepared.effects.some(
          (effect) => effect.kind === 'prepare-question',
        ),
        presses: presses(prepared.effects),
      },
      expected: { prepared: true, presses: ['request_floor'] },
    });
    const granted = run(
      opponentRules,
      [
        { type: 'answered', outcome: 'committed' },
        view({
          version: 6,
          nowMs: first + 3_000,
          interjection: heldBy('bot', first + 3_000),
        }),
      ],
      prepared,
    );
    const said = run(opponentRules, [{ type: 'line-said' }], granted);
    assert({
      given: 'its offer granted, then its question said',
      should: 'play the question at once, then end its own point',
      actual: { asked: granted.effects, ended: presses(said.effects) },
      expected: { asked: [{ kind: 'ask' }], ended: ['end_interjection'] },
    });
  });

  test('a question not ready by its instant is not offered there', () => {
    const unready = run(opponentRules, [
      view({ nowMs: first - PREPARE_LEAD_MS }),
      { type: 'due', nowMs: first },
    ]);
    assert({
      given: 'a question still being prepared at the first instant',
      should: 'skip that instant and keep preparing for the second',
      actual: { presses: presses(unready.effects), part: unready.part },
      expected: {
        presses: [],
        part: {
          role: 'opponent',
          phase: 'questioning',
          next: 1,
          ready: false,
        },
      },
    });
  });

  test('it skips an instant its side cannot use', () => {
    const at = (over: Partial<FloorView>) =>
      presses(
        run(opponentRules, [
          view({ nowMs: first - PREPARE_LEAD_MS }),
          { type: 'line-ready' },
          view({ nowMs: first, ...over }),
        ]).effects,
      );
    assert({
      given:
        'at its instant: a partner’s offer standing, its cooldown running, or anyone holding the floor',
      should: 'offer nothing',
      actual: [
        at({ interjection: offered('mate', first - 100) }),
        at({ cooldowns: [{ participantId: 'bot', untilMs: first + 1 }] }),
        at({ interjection: heldBy('other', first - 100) }),
        at({ interjection: heldBy('judge', first - 100, false) }),
      ],
      expected: [[], [], [], []],
    });
    assert({
      given: 'a partner’s point already accepted this speech',
      should: 'offer nothing more in it',
      actual: run(opponentRules, [
        view({
          nowMs: first,
          points: [
            { participantId: 'mate', startedAtMs: 90_000, endedAtMs: 100_000 },
          ],
        }),
      ]).part,
      expected: { role: 'opponent', phase: 'done' },
    });
  });

  test('every offer is decided from the stored Round (DEC-538)', () => {
    const offering = run(opponentRules, [
      view({ nowMs: first - PREPARE_LEAD_MS }),
      { type: 'line-ready' },
      { type: 'due', nowMs: first },
    ]);
    const committed = run(
      opponentRules,
      [
        { type: 'answered', outcome: 'unknown' },
        view({
          version: 6,
          nowMs: first + 400,
          interjection: offered('bot', first + 50),
          commands: [{ type: 'request_floor', atMs: first + 50 }],
        }),
        { type: 'due', nowMs: first + 500 },
      ],
      offering,
    );
    assert({
      given: 'an offer whose answer was lost after it was stored',
      should: 'never offer again: its command is in the segment',
      actual: { presses: presses(committed.effects), phase: committed.part },
      expected: {
        presses: [],
        phase: { role: 'opponent', phase: 'offered', next: 0 },
      },
    });
    const lost = run(
      opponentRules,
      [{ type: 'answered', outcome: 'unknown' }, view({ nowMs: first + 400 })],
      offering,
    );
    assert({
      given:
        'an offer submitted but never stored, read inside the instant’s grace',
      should: 'decide afresh and offer once',
      actual: presses(lost.effects),
      expected: ['request_floor'],
    });
  });

  test('a question that fails to prepare is asked for again for the next instant', () => {
    const failed = run(opponentRules, [
      view({ nowMs: first - PREPARE_LEAD_MS }),
      { type: 'line-failed' },
    ]);
    const prepared = run(
      opponentRules,
      [{ type: 'due', nowMs: second - PREPARE_LEAD_MS }],
      failed,
    );
    assert({
      given:
        'its first question failing to prepare, then its second instant coming near',
      should: 'wait for the second instant and prepare a new question for it',
      actual: {
        after: failed.part,
        prepares: prepared.effects.some(
          (effect) => effect.kind === 'prepare-question',
        ),
      },
      expected: {
        after: { role: 'opponent', phase: 'waiting', next: 1 },
        prepares: true,
      },
    });
  });

  test('a stale version is a re-read, not a refusal of the decision (DEC-538)', () => {
    const offering = run(opponentRules, [
      view({ nowMs: first - PREPARE_LEAD_MS }),
      { type: 'line-ready' },
      { type: 'due', nowMs: first },
    ]);
    assert({
      given:
        'an offer refused as stale because another press moved the Round, then a read inside the instant’s grace',
      should: 'decide again from the new version and offer once more',
      actual: run(
        opponentRules,
        [
          { type: 'answered', outcome: 'stale' },
          view({ version: 6, nowMs: first + 300 }),
        ],
        offering,
      ).effects,
      expected: [
        {
          kind: 'press',
          press: { type: 'request_floor' },
          expectedVersion: 6,
        },
      ],
    });
    const standing = view({
      nowMs: 120_000,
      interjection: offered('a', 119_000),
    });
    const granting = run(owner, [
      standing,
      { type: 'boundary', nowMs: 121_000 },
    ]);
    assert({
      given:
        'a speaker’s grant refused as stale, then a read at the new version',
      should: 'decide again rather than treat the decision as refused',
      actual: presses(
        run(
          owner,
          [
            { type: 'answered', outcome: 'stale' },
            view({
              version: 6,
              nowMs: 128_500,
              interjection: offered('a', 119_000),
            }),
          ],
          granting,
        ).effects,
      ),
      expected: ['grant_floor'],
    });
  });

  test('a restarted opponent (BOTI-5)', () => {
    assert({
      given: 'a seat restarted after both instants passed or were offered at',
      should: 'never offer at them again',
      actual: [
        run(opponentRules, [view({ nowMs: second + OFFER_GRACE_MS })]).part,
        run(opponentRules, [
          view({
            nowMs: second,
            commands: [
              { type: 'request_floor', atMs: first + 10 },
              { type: 'request_floor', atMs: second + 10 },
            ],
          }),
        ]).part,
      ],
      expected: [
        { role: 'opponent', phase: 'done' },
        { role: 'opponent', phase: 'done' },
      ],
    });
    assert({
      given: 'a seat restarted holding its point, its question not yet said',
      should: 'say its question',
      actual: run(opponentRules, [
        view({
          nowMs: first + 4_000,
          interjection: heldBy('bot', first + 3_000),
        }),
      ]).effects,
      expected: [{ kind: 'ask' }],
    });
    assert({
      given: 'a seat restarted holding its point, its question already stored',
      should: 'end the point, saying nothing again',
      actual: presses(
        run({ ...opponentRules, ownLinesEndedAtMs: [first + 6_000] }, [
          view({
            nowMs: first + 7_000,
            interjection: heldBy('bot', first + 3_000),
          }),
        ]).effects,
      ),
      expected: ['end_interjection'],
    });
  });
});
