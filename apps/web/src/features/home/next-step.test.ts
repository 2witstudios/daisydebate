import { addMs } from '@daisy/clock';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  nextStep,
  RECENT_RESULT_MS,
  type HomeFacts,
  type HeldRoom,
  type InvitedRoom,
} from './next-step';
import type { FinishedRound } from '../profile/read-profile';

setupRitewayBun();

const now = '2026-11-30T12:00:00.000Z';
const ago = (ms: number) => addMs(now, -ms);

const heldRoom: HeldRoom = {
  id: 'room_held',
  title: 'Held room',
  phase: 'assembling',
  href: '/rooms/room_held',
};
const invitation: InvitedRoom = {
  roomId: 'room_invited',
  title: 'Invited room',
  inviter: 'host',
  seat: 'side',
};
const finished = (completedAt: string): FinishedRound => ({
  roundId: 'round_1',
  completedAt,
  resolution: 'This house would vote',
  result: 'win',
});
const none: HomeFacts = {
  heldRoom: null,
  invitation: null,
  record: null,
  inviter: null,
};

describe('nextStep', () => {
  test('the Room a member holds comes first', () => {
    assert({
      given: 'a held Room, an invitation and a fresh result',
      should: 'lead back to the held Room',
      actual: nextStep(
        {
          heldRoom,
          invitation,
          record: { latest: finished(ago(1000)), finishedAny: true },
          inviter: null,
        },
        now,
      ),
      expected: { kind: 'room', room: heldRoom },
    });
  });

  test('a waiting invitation comes before a result', () => {
    assert({
      given: 'no held Room, an open invitation and a fresh result',
      should: 'lead to the invited Room',
      actual: nextStep(
        {
          ...none,
          invitation,
          record: { latest: finished(ago(1000)), finishedAny: true },
        },
        now,
      ).kind,
      expected: 'invitation',
    });
  });

  test('a Round finished within the window is the next thing to read', () => {
    const round = finished(ago(RECENT_RESULT_MS));
    assert({
      given: 'a Round completed exactly at the edge of the recency window',
      should: 'show its result',
      actual: nextStep(
        { ...none, record: { latest: round, finishedAny: true } },
        now,
      ),
      expected: { kind: 'result', round },
    });
  });

  test('an older result is history, not news', () => {
    assert({
      given: 'a member whose newest Round ended just past the window',
      should: 'send them to the Lobby',
      actual: nextStep(
        {
          ...none,
          record: {
            latest: finished(ago(RECENT_RESULT_MS + 1)),
            finishedAny: true,
          },
        },
        now,
      ).kind,
      expected: 'lobby',
    });
  });

  test('a result dated after now is never shown', () => {
    assert({
      given: 'a completion time in the future of the render',
      should: 'not lead with it',
      actual: nextStep(
        {
          ...none,
          record: { latest: finished(ago(-60_000)), finishedAny: true },
        },
        now,
      ).kind,
      expected: 'lobby',
    });
  });

  test('a newcomer is sent to a first Round, named by who invited them', () => {
    const newcomer = { latest: null, finishedAny: false };
    assert({
      given: 'a member who has finished no Round, alone and invited by @ada',
      should: 'make the first Round the next step, carrying the inviter',
      actual: [
        nextStep({ ...none, record: newcomer }, now),
        nextStep({ ...none, record: newcomer, inviter: 'ada' }, now),
      ],
      expected: [
        { kind: 'first-round', inviter: null },
        { kind: 'first-round', inviter: 'ada' },
      ],
    });
  });

  test('an unreadable record is never a guess', () => {
    assert({
      given: 'a record read that failed',
      should: 'neither welcome a newcomer nor show a result',
      actual: nextStep(none, now).kind,
      expected: 'lobby',
    });
  });
});
