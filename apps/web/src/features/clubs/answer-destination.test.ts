import { assert, setupRitewayBun, test } from 'riteway/bun';
import { answerDestination } from './answer-destination';

setupRitewayBun();

test('a seat invitee goes on to the right next step (LAUNCH-19.11)', () => {
  assert({
    given: 'a Youth debater accepting, an adult accepting, and a decline',
    should:
      'take the Youth debater to the media release, the adult to billing, and a decline home',
    actual: [
      answerDestination('accept', true),
      answerDestination('accept', false),
      answerDestination('decline', true),
    ],
    expected: ['/settings#media-release', '/settings/billing', '/'],
  });
});
