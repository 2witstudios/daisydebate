import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { initialSpeakerState, type DutyRules } from './duty';
import { rebuiltSpeakerState, type SaidLine } from './rebuilt-duty';

setupRitewayBun();

const asker: DutyRules = { crossEx: true, asks: true, maxAttempts: 2 };
const respondent: DutyRules = { crossEx: true, asks: false, maxAttempts: 2 };
const speech: DutyRules = { crossEx: false, asks: true, maxAttempts: 2 };
const self = 'bot';
const peers = ['peer'];
const line = (participantId: string, endedAtMs: number): SaidLine => ({
  participantId,
  endedAtMs,
});
const rebuilt = (rules: DutyRules, ...lines: SaidLine[]) =>
  rebuiltSpeakerState(rules, { self, peers, lines });

describe('rebuiltSpeakerState (INTX-20)', () => {
  test('a restarted asker whose question is the last line', () => {
    assert({
      given:
        'an asker restarted mid cross-examination after its question, with no answer yet',
      should: 'wait for the answer and never ask again',
      actual: rebuilt(asker, line(self, 5_000)).duty,
      expected: { status: 'waiting', onSilence: null, yielded: null },
    });
    assert({
      given: 'an asker restarted after an answer it then followed up',
      should: 'wait for the answer to its latest question',
      actual: rebuilt(
        asker,
        line(self, 5_000),
        line('peer', 9_000),
        line(self, 12_000),
      ),
      expected: {
        duty: { status: 'waiting', onSilence: null, yielded: null },
        answeredThroughMs: 9_000,
        midTurn: [],
      },
    });
  });

  test('a restarted seat whose peer spoke last', () => {
    assert({
      given: 'an asker restarted after the peer answered its question',
      should: 'owe an answer to the peer’s last line, not drop it',
      actual: rebuilt(asker, line(self, 5_000), line('peer', 9_000)).duty,
      expected: {
        status: 'owed',
        to: {
          kind: 'peer-turn',
          peer: 'peer',
          spokeUntilMs: 9_000,
          brief: false,
          onSilence: null,
        },
        attempts: 0,
        setbacks: 0,
        paused: false,
      },
    });
    assert({
      given: 'a respondent restarted after the asker’s question',
      should: 'owe the answer to that question',
      actual: rebuilt(respondent, line('peer', 4_000)).duty,
      expected: {
        status: 'owed',
        to: {
          kind: 'peer-turn',
          peer: 'peer',
          spokeUntilMs: 4_000,
          brief: false,
          onSilence: null,
        },
        attempts: 0,
        setbacks: 0,
        paused: false,
      },
    });
    assert({
      given: 'a respondent restarted after answering',
      should: 'wait, with the question it answered counted as answered',
      actual: rebuilt(respondent, line('peer', 4_000), line(self, 7_000)),
      expected: {
        duty: { status: 'waiting', onSilence: null, yielded: null },
        answeredThroughMs: 4_000,
        midTurn: [],
      },
    });
  });

  test('lines the seat does not answer', () => {
    assert({
      given: 'a partner’s line after the asker’s question',
      should: 'not count as an answer to owe',
      actual: rebuilt(asker, line(self, 5_000), line('partner', 8_000)).duty,
      expected: { status: 'waiting', onSilence: null, yielded: null },
    });
  });

  test('nothing said yet', () => {
    assert({
      given: 'an asker and a respondent claimed before any line',
      should: 'start as a fresh claim does',
      actual: [rebuilt(asker), rebuilt(respondent)],
      expected: [initialSpeakerState(asker), initialSpeakerState(respondent)],
    });
  });
});

describe('rebuiltSpeakerState (BOTI-5)', () => {
  test('a restarted speech', () => {
    assert({
      given: 'a speaker restarted after lines of its own speech were said',
      should: 'owe a continuation from after its last whole phrase',
      actual: rebuilt(speech, line(self, 5_000), line('peer', 7_000)).duty,
      expected: {
        status: 'owed',
        to: { kind: 'continuation' },
        attempts: 0,
        setbacks: 0,
        paused: false,
      },
    });
    assert({
      given:
        'a speaker claimed before saying anything, and a seat in someone else’s speech',
      should: 'start as a fresh claim does',
      actual: [
        rebuilt(speech, line('peer', 7_000)),
        rebuilt({ ...speech, asks: false }, line(self, 5_000)),
      ],
      expected: [
        initialSpeakerState(speech),
        initialSpeakerState({ ...speech, asks: false }),
      ],
    });
  });
});
