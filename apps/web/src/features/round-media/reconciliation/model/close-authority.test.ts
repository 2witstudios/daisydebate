import { assert, setupRitewayBun, test } from 'riteway/bun';
import { closeContradicted } from './close-authority';
setupRitewayBun();

const grants = (publish: ('camera' | 'microphone')[], subscribe = true) => ({
  publish,
  subscribe,
  hidden: false,
  capture: false as const,
});

test('a close is refused only when the freshest checkpoint still grants what it removes', () => {
  const open = grants(['camera', 'microphone']);
  const closed = grants(['camera']);
  assert({
    given: 'a close of the microphone the fresh checkpoint also closes',
    should: 'stand',
    actual: closeContradicted({
      current: open,
      planned: closed,
      fresh: closed,
    }),
    expected: false,
  });
  assert({
    given:
      'a close of the microphone planned from an older floor, the fresh checkpoint granting it again',
    should: 'be refused before it is sent',
    actual: closeContradicted({ current: open, planned: closed, fresh: open }),
    expected: true,
  });
  assert({
    given: 'a close of hearing the fresh checkpoint still grants',
    should: 'be refused',
    actual: closeContradicted({
      current: open,
      planned: grants(['camera', 'microphone'], false),
      fresh: open,
    }),
    expected: true,
  });
  assert({
    given: 'a close that removes a source the fresh checkpoint never granted',
    should: 'stand, though the fresh checkpoint closes more',
    actual: closeContradicted({
      current: open,
      planned: closed,
      fresh: grants([], false),
    }),
    expected: false,
  });
});
