import { createElement as h } from 'react';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { sampleRound } from '../mock/debate-room.test-support';
import { renderAccessible } from '../../test-support/rendered/accessible';
import { DebateRoom } from './room';
import { ROUND_ANNOUNCER_ID } from './round-announcer';

setupRitewayBun();

describe('RoundAnnouncer', () => {
  test('the room’s one voice is in the first HTML, saying nothing yet', () => {
    const room = renderAccessible(
      h(DebateRoom, { round: sampleRound('own-speech', 'casual') }),
    );
    const voice = room
      .all('status')
      .find((element) => element.id === ROUND_ANNOUNCER_ID);
    assert({
      given: 'a debater’s room on its first render, mid-speech',
      should:
        'hold one empty polite region for the Round’s changes, so it never speaks on arrival',
      actual: [voice === undefined, voice?.textContent],
      expected: [false, ''],
    });
  });

  test('the floor notice shows, and leaves speaking to the announcer', () => {
    const round = sampleRound('opponent-speaking', 'casual');
    const room = renderAccessible(
      h(DebateRoom, {
        round: {
          ...round,
          interjection: {
            role: 'requesting',
            kind: 'poi',
            window: 'open',
            opensInMs: 0,
            requests: [],
            ownRequestLapsesInMs: 8_000,
            holder: null,
          },
        },
      }),
    );
    assert({
      given: 'a standing point of information',
      should: 'show it without a live region of its own',
      actual: [
        room.textContent().includes('Your point of information is waiting'),
        room
          .all('status')
          .some((element) =>
            element.textContent?.includes('point of information'),
          ),
      ],
      expected: [true, false],
    });
  });
});
