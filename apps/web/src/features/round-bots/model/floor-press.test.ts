import { createAppError, createRefusal } from '@daisy/errors';
import { roundCommandEnvelopeSchema } from '@daisy/protocol/round-command';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { pressEnvelope, pressOutcomeOf } from './floor-press';
import { floorEvents, type FloorView } from './floor-view';

setupRitewayBun();

const id = (letter: string) => letter.repeat(24);
const at = {
  participantId: id('p'),
  sequence: 3,
  expectedVersion: 9,
  commandId: id('c'),
};

describe('pressEnvelope (BOTI-1)', () => {
  test('each press, as its own participant, naming its segment and a fresh id', () => {
    const envelopes = [
      pressEnvelope({ type: 'request_floor' }, at),
      pressEnvelope(
        { type: 'grant_floor', requesterParticipantId: id('r') },
        at,
      ),
      pressEnvelope({ type: 'decline_requests' }, at),
      pressEnvelope({ type: 'end_interjection' }, at),
    ];
    assert({
      given: 'the four presses a bot seat makes',
      should: 'each be an envelope the shared Round command path accepts',
      actual: envelopes.map(
        (envelope) => roundCommandEnvelopeSchema.safeParse(envelope).data,
      ),
      expected: envelopes,
    });
    assert({
      given: 'an offer',
      should: 'name a point of information, the seat and the segment',
      actual: envelopes[0],
      expected: {
        version: 1,
        commandId: id('c'),
        expectedVersion: 9,
        command: {
          type: 'request_floor',
          participantId: id('p'),
          sequence: 3,
          kind: 'poi',
        },
      },
    });
  });
});

describe('pressOutcomeOf (DEC-538)', () => {
  test('what an answer means', () => {
    assert({
      given:
        'an accepted press, a conflict refusal, an authorization refusal, a lost answer and an infrastructure failure',
      should:
        'read as committed, refused (final), refused, and unknown for the last two',
      actual: [
        pressOutcomeOf({ ok: true }),
        pressOutcomeOf({
          ok: false,
          error: createRefusal('CONFLICT', 'illegal-command'),
        }),
        pressOutcomeOf({ ok: false, error: createAppError('AUTHORIZATION') }),
        pressOutcomeOf({ ok: false, error: new Error('socket closed') }),
        pressOutcomeOf({ ok: false, error: createAppError('INFRASTRUCTURE') }),
      ],
      expected: ['committed', 'refused', 'refused', 'unknown', 'unknown'],
    });
    assert({
      given:
        'a press refused because the Round moved between its read and the press',
      should:
        'read as stale: it certainly did not commit, and is not a refusal of the decision',
      actual: pressOutcomeOf({
        ok: false,
        error: createRefusal('CONFLICT', 'stale-version'),
      }),
      expected: 'stale',
    });
  });
});

describe('floorEvents (BOTI-1)', () => {
  const view = (interjection: FloorView['interjection']): FloorView => ({
    version: 1,
    nowMs: 0,
    segment: { durationMs: 360_000, dueAtMs: 360_000 },
    interjection,
    cooldowns: [],
    commands: [],
    points: [],
  });
  const offers = view({
    phase: 'requested',
    requests: [
      { participantId: 'a', requestedAtMs: 10 },
      { participantId: 'b', requestedAtMs: 20 },
    ],
  });
  test('the changes between two reads', () => {
    assert({
      given: 'nothing, then two offers, then a grant to one, then its end',
      should:
        'hear offered twice, granted with the other lapsed, then point-ended',
      actual: [
        floorEvents(view({ phase: 'none' }), offers),
        floorEvents(
          offers,
          view({
            phase: 'speaking',
            holderParticipantId: 'a',
            grantedAtMs: 30,
            point: true,
          }),
        ),
        floorEvents(
          view({
            phase: 'speaking',
            holderParticipantId: 'a',
            grantedAtMs: 30,
            point: true,
          }),
          view({ phase: 'none' }),
        ),
      ],
      expected: [
        [
          { type: 'offered', offer: { participantId: 'a', requestedAtMs: 10 } },
          { type: 'offered', offer: { participantId: 'b', requestedAtMs: 20 } },
        ],
        [
          { type: 'lapsed', participantId: 'b' },
          { type: 'granted', holderParticipantId: 'a', grantedAtMs: 30 },
        ],
        [{ type: 'point-ended', holderParticipantId: 'a' }],
      ],
    });
  });
});
