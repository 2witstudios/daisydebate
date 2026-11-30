import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { sampleRound } from '../mock/debate-room.test-support';
import type { LocalPublication } from '../../features/round-media/model/media-publication';
import type { RoundSnapshot } from './round';
import {
  microphoneLeftToStatusLine,
  spokenChange,
  spokenFloor,
  spokenFloorKey,
} from './spoken-floor';

setupRitewayBun();

const negative = (phase: Parameters<typeof sampleRound>[0]) =>
  sampleRound(phase, 'casual');

const said = (
  before: RoundSnapshot,
  after: RoundSnapshot,
  publications: readonly [LocalPublication, LocalPublication] = [null, null],
) =>
  spokenChange(
    spokenFloor(before, publications[0]),
    spokenFloor(after, publications[1]),
  );

type Interjection = NonNullable<RoundSnapshot['interjection']>;

const withInterjection = (
  round: RoundSnapshot,
  interjection: Partial<Interjection>,
): RoundSnapshot => ({
  ...round,
  interjection: {
    role: 'audience',
    kind: 'poi',
    window: null,
    opensInMs: 0,
    requests: [],
    ownRequestLapsesInMs: null,
    holder: null,
    ...interjection,
  },
});

const maya = {
  participantId: 'p-maya',
  name: 'Maya Okafor',
  kind: 'poi',
} as const;

describe('spokenFloor: the stage', () => {
  test('a new stage names the speech and who has the floor', () => {
    const before = negative('prep');
    assert({
      given: 'prep giving way to the opponent’s speech, then the seat’s own',
      should:
        'name the speech and its speaker, then the seat’s own speech with its live microphone',
      actual: [
        said(before, negative('opponent-speaking')),
        said(negative('opponent-speaking'), negative('own-speech'), [
          null,
          'published',
        ]),
      ],
      expected: [
        'First affirmative rebuttal: Maya Okafor, Affirmative, has the floor.',
        'Your speech: Negative rebuttal. Your microphone is live.',
      ],
    });
  });

  test('cross-examination says who asks', () => {
    assert({
      given: 'a cross-examination this seat leads',
      should:
        'say the seat asks, and that its microphone is granted but not yet heard',
      actual: said(negative('opponent-speaking'), negative('cross-ex')),
      expected:
        'Cross-examination of the affirmative: you ask the questions. Your microphone is permitted; it is not yet heard.',
    });
  });

  test('prep and the judging window', () => {
    assert({
      given: 'the seat’s own prep, then the end of the speeches after its own',
      should:
        'name the prep clock, then say who is deciding and that its microphone closed',
      actual: [
        said(negative('opponent-speaking'), negative('prep')),
        said(negative('own-speech'), {
          ...negative('judging'),
          micLive: false,
        }),
      ],
      expected: [
        'Your prep is running.',
        'The speeches are over. The judge is writing the ballot. Your microphone is closed.',
      ],
    });
  });

  test('between speeches, the clock says what runs', () => {
    const before = negative('opponent-speaking');
    const waiting = (clock: RoundSnapshot['clock']): RoundSnapshot => ({
      ...before,
      phase: 'waiting',
      liveIndex: 5,
      micLive: false,
      clock,
    });
    assert({
      given:
        'the countdown to the next speech, the first speech’s length shown before the Round starts, and the other side’s prep',
      should:
        'name the speech about to start, say nothing for a length that is only shown, and name the prep',
      actual: [
        said(
          before,
          waiting({
            kind: 'countdown',
            label: 'Starts in',
            remainingMs: 9_000,
          }),
        ),
        said(
          before,
          waiting({
            kind: 'preview',
            label: 'AC · Affirmative constructive',
            remainingMs: 300_000,
          }),
        ),
        said(
          before,
          waiting({
            kind: 'prep',
            label: 'Affirmative prep',
            remainingMs: 60_000,
          }),
        ),
      ],
      expected: [
        'Negative rebuttal is about to start.',
        null,
        'Affirmative prep is running.',
      ],
    });
  });

  test('time passing alone says nothing', () => {
    const speech = negative('own-speech');
    const later: RoundSnapshot = {
      ...speech,
      clock: { kind: 'speech', label: 'NR', remainingMs: 12_000 },
    };
    const unread: RoundSnapshot = { ...speech, clock: null };
    assert({
      given: 'the same speech a few minutes on, and with its clock unread',
      should: 'say nothing: the clock’s own marks speak time',
      actual: [said(speech, later), said(speech, unread)],
      expected: [null, null],
    });
  });

  test('the key changes exactly when something would be said', () => {
    const speech = negative('own-speech');
    assert({
      given: 'the same speech later, and the next stage',
      should: 'keep the key, then change it',
      actual: [
        spokenFloorKey(spokenFloor(speech)) ===
          spokenFloorKey(
            spokenFloor({
              ...speech,
              clock: { kind: 'speech', label: 'NR', remainingMs: 1 },
            }),
          ),
        spokenFloorKey(spokenFloor(speech)) ===
          spokenFloorKey(spokenFloor(negative('judging'))),
      ],
      expected: [true, false],
    });
  });
});

describe('spokenFloor: the microphone', () => {
  test('the grant, then the device’s evidence, as the controls show them', () => {
    const speech = negative('own-speech');
    const closed: RoundSnapshot = { ...speech, micLive: false };
    assert({
      given:
        'a granted speech whose microphone starts publishing, then drops, then the grant closes',
      should:
        'say live only once it publishes, leave a loss on the floor to the media status line, say a loss the floor arrives to, then say closed; a seat off the floor never hears its connection',
      actual: [
        said(speech, speech, [null, 'published']),
        said(speech, speech, ['published', 'ill']),
        said(speech, speech, ['published', 'failed']),
        said(speech, speech, ['published', 'disconnected']),
        said(closed, speech, ['disconnected', 'disconnected']),
        said(speech, closed, ['ill', null]),
        said(closed, closed, [null, 'ill']),
      ],
      expected: [
        'Your microphone is live.',
        // Said once, by the media status line with its Retry (ISSUE-1586).
        null,
        null,
        null,
        // Lost before the floor arrived: the line said it then, not now.
        'Your microphone is not connected.',
        'Your microphone is closed.',
        null,
      ],
    });
  });
});

describe('microphoneLeftToStatusLine (ISSUE-1586)', () => {
  test('a loss on the floor is the status line’s; one the floor arrives to is not', () => {
    const speech = negative('own-speech');
    const closed: RoundSnapshot = { ...speech, micLive: false };
    const left = (
      before: RoundSnapshot,
      after: RoundSnapshot,
      publications: readonly [LocalPublication, LocalPublication],
    ) =>
      microphoneLeftToStatusLine(
        spokenFloor(before, publications[0]),
        spokenFloor(after, publications[1]),
      );
    assert({
      given:
        'a live microphone that fails, one that reconnects, the floor arriving to a lost one, and no change',
      should:
        'leave the two drops to the status line and keep the other two the announcer’s',
      actual: [
        left(speech, speech, ['published', 'failed']),
        left(speech, speech, ['published', 'ill']),
        left(closed, speech, ['disconnected', 'disconnected']),
        left(speech, speech, ['published', 'published']),
      ],
      expected: [true, true, false, false],
    });
  });
});

describe('spokenFloor: interjections (LAUNCH-12.3)', () => {
  const speech = negative('opponent-speaking');

  test('the speaker hears a point offered, and the floor going and returning', () => {
    const owner = { ...negative('own-speech') };
    const offered = withInterjection(owner, {
      role: 'owner',
      requests: [{ ...maya, lapsesInMs: 10_000 }],
    });
    const taken = withInterjection(owner, {
      role: 'owner',
      holder: { ...maya, remainingMs: 15_000, clockStopped: false },
    });
    const back = withInterjection(owner, { role: 'owner' });
    assert({
      given: 'a point offered to the speaker, accepted, then over',
      should: 'say each once, in the point’s words',
      actual: [
        said(withInterjection(owner, { role: 'owner' }), offered),
        said(offered, taken),
        said(taken, back),
      ],
      expected: [
        'Maya Okafor offers a point of information.',
        'Maya Okafor has the point of information.',
        'The point of information is over.',
      ],
    });
  });

  test('the speaker hears an offer go away by itself, and a point end before the next speech', () => {
    const owner = negative('own-speech');
    const offered = withInterjection(owner, {
      role: 'owner',
      requests: [{ ...maya, lapsesInMs: 10_000 }],
    });
    const held = withInterjection(owner, {
      role: 'owner',
      holder: { ...maya, remainingMs: 15_000, clockStopped: false },
    });
    assert({
      given:
        'an offer to the speaker that lapses or is withdrawn, and a held point when the speech closes',
      should:
        'say nobody waits any more, and say the point is over before the next speech',
      actual: [
        said(offered, withInterjection(owner, { role: 'owner' })),
        said(held, negative('judging'), ['published', 'published']),
      ],
      expected: [
        'Nobody is waiting for the floor now.',
        'The point of information is over. The speeches are over. The judge is writing the ballot. Your microphone is live.',
      ],
    });
  });

  test('a speaker’s waiting offers growing or shrinking say only the new set', () => {
    const owner = negative('own-speech');
    const sam = { ...maya, participantId: 'p-sam', name: 'Sam Lee' };
    const waiting = (...who: readonly (typeof maya | typeof sam)[]) =>
      withInterjection(owner, {
        role: 'owner',
        requests: who.map((one) => ({ ...one, lapsesInMs: 10_000 })),
      });
    assert({
      given: 'one offer, then a second, then the first withdrawn',
      should: 'say the count, then the one left, and never that nobody waits',
      actual: [
        said(waiting(maya), waiting(maya, sam)),
        said(waiting(maya, sam), waiting(sam)),
      ],
      expected: [
        '2 waiting: points of information.',
        'Sam Lee offers a point of information.',
      ],
    });
  });

  test('the one who offered hears it waiting, taken, or not taken', () => {
    const open = withInterjection(speech, { role: 'audience', window: 'open' });
    const waiting = withInterjection(speech, {
      role: 'requesting',
      requests: [{ ...maya, participantId: 'p-sam', lapsesInMs: 9_000 }],
      ownRequestLapsesInMs: 9_000,
    });
    const holding = withInterjection(speech, {
      role: 'holder',
      holder: {
        ...maya,
        participantId: 'p-sam',
        name: 'Sam Reyes',
        remainingMs: 15_000,
        clockStopped: false,
      },
    });
    assert({
      given:
        'points opening, an offer standing, then taken; one declined or lapsed with the window still open; and a held point ending mid-window',
      should:
        'say the window opened, the offer waits, the floor is theirs, the offer was not taken, and the point is over, each before the window it leaves',
      actual: [
        said(withInterjection(speech, { window: 'protected-start' }), open),
        said(open, waiting),
        said(waiting, holding),
        said(waiting, open),
        said(holding, open),
      ],
      expected: [
        'Points of information are open.',
        'Your point of information is waiting.',
        'You have the floor for your point of information.',
        'Your point of information was not taken. Points of information are open.',
        'The point of information is over. Points of information are open.',
      ],
    });
  });

  test('an offer that lapses with the window closing says it was not taken', () => {
    const waiting = withInterjection(speech, { role: 'requesting' });
    assert({
      given: 'a standing offer that sits down as the speech ends its window',
      should: 'say it was not taken, then that the window closed',
      actual: said(
        waiting,
        withInterjection(speech, { window: 'protected-end' }),
      ),
      expected:
        'Your point of information was not taken. Points of information are closed for the rest of this speech.',
    });
  });

  test('another seat taking the floor ends this seat’s standing offer', () => {
    const waiting = withInterjection(speech, { role: 'requesting' });
    const other = withInterjection(speech, {
      role: 'audience',
      holder: { ...maya, remainingMs: 15_000, clockStopped: false },
    });
    assert({
      given: 'this seat’s offer standing when the speaker takes another’s',
      should: 'say its own was not taken, then who has the point',
      actual: said(waiting, other),
      expected:
        'Your point of information was not taken. Maya Okafor has the point of information.',
    });
  });

  test('an offer that sits down with nothing after it', () => {
    assert({
      given: 'a standing offer and then no interjection at all',
      should: 'say the offer was not taken',
      actual: said(withInterjection(speech, { role: 'requesting' }), speech),
      expected: 'Your point of information was not taken.',
    });
  });
});

describe('spokenFloor: called prep', () => {
  test('a side calling prep is said once', () => {
    const speech = negative('opponent-speaking');
    const called: RoundSnapshot = {
      ...speech,
      prepCalled: {
        side: 'Affirmative',
        own: false,
        before: 'first affirmative rebuttal',
        after: 'negative constructive',
      },
    };
    assert({
      given: 'the other side calling prep during a speech',
      should: 'say who called it and when it starts',
      actual: said(speech, called),
      expected:
        'Affirmative called prep. It starts the moment the negative constructive ends.',
    });
  });
});
