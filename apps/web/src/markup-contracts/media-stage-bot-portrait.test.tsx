import { createElement as h } from 'react';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { renderMarkup } from '../test-support/rendered/markup';
import { MediaStage } from '../ui/round-media/media-stage';
import { neg, view } from '../ui/debate-room/live-round.test-support';

setupRitewayBun();

type Stage = Parameters<typeof MediaStage>[0];
/** The stage for a Round whose negative seat is a bot of this name. */
const stage = (label: string, speaking: boolean | null) =>
  renderMarkup(
    h(MediaStage, {
      nowMs: 0,
      view: {
        ...view,
        participants: view.participants.map((seat) =>
          'id' in seat && seat.id === neg.id ? { ...seat, label } : seat,
        ),
      },
      media: {
        peers: [{ participantId: neg.id, identity: 'bot', microphone: true }],
      } as Stage['media'],
      microphoneConfirmed: true,
      tracks:
        speaking === null
          ? []
          : ([
              {
                identity: 'bot',
                source: 'microphone',
                local: false,
                muted: false,
                speaking,
              },
            ] as unknown as Stage['tracks']),
      handles: [],
      connection: 'live',
      ownIdentity: null,
      ownMuted: false,
      remotePeers: [],
    }),
  );

/**
 * The portrait in a Round tile is decorative: the tile's caption names the
 * seat and says "Speaking", so the drawing carries no role, name or state
 * for the role helper to read. What is asserted is the markup the portrait
 * stylesheet animates by attribute.
 */
describe('a bot seat’s Round tile', () => {
  test('draws a bot that has a shipped character, and moves its mouth while it is heard', () => {
    assert({
      given:
        'the bot Wren with no microphone track, with one that is quiet, and with one heard speaking',
      should: 'draw its portrait each time, speaking only in the last',
      actual: [null, false, true].map((speaking) => {
        const html = stage('Wren', speaking);
        return [
          html.includes(`data-bot="${neg.id}"`),
          html.includes('data-speaking="true"'),
        ];
      }),
      expected: [
        [true, false],
        [true, false],
        [true, true],
      ],
    });
  });
  test('keeps the initials for a bot with no shipped character', () => {
    const html = stage('Practice bot', true);
    assert({
      given: 'a bot whose name maps to no shipped look',
      should: 'show its initials and invent no face',
      actual: [html.includes('data-bot='), html.includes('>Pr<')],
      expected: [false, true],
    });
  });
});
