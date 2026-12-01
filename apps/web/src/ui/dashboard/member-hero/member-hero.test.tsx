import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import type { NextStep } from '../../../features/home/next-step';
import { renderAccessible } from '../../../test-support/rendered/accessible';
import { MemberHero } from './member-hero';

setupRitewayBun();

const roomHref = `/rounds/${'a'.repeat(24)}/room`;
const lobbyHref = '/lobby?lobby=open';

const hero = (step: NextStep) =>
  renderAccessible(
    <MemberHero username="ada-byron" step={step} lobbyHref={lobbyHref} />,
  );

const hrefs = (view: ReturnType<typeof renderAccessible>) =>
  view.all('link').map((link) => link.getAttribute('href'));

describe('MemberHero', () => {
  test('a returning member is sent to the Lobby', () => {
    const view = hero({ kind: 'lobby' });
    assert({
      given: 'a member with nothing waiting',
      should:
        'welcome them back in the h1 and lead with their Lobby, then New room, with no waitlist',
      actual: [
        // The hero's h1 and the phone's own; CSS shows one at a time.
        view.count('heading', 'Welcome back, ada-byron', { level: 1 }),
        hrefs(view),
        /waitlist/i.test(view.textContent()) || view.count('textbox') > 0,
      ],
      expected: [2, [lobbyHref, '/play/room'], false],
    });
  });

  test('a newcomer is welcomed, not welcomed back', () => {
    const view = hero({ kind: 'first-round', inviter: null });
    assert({
      given: 'a member who has finished no Round',
      should: 'welcome them and lead to a first Round in their Lobby',
      actual: [
        view.has('heading', 'Welcome to Daisy, ada-byron', { level: 1 }),
        /Welcome back/.test(view.textContent()),
        view.attribute('link', 'Find your first round', 'href'),
      ],
      expected: [true, false, lobbyHref],
    });
  });

  test('an invited newcomer is told who invited them', () => {
    const view = hero({ kind: 'first-round', inviter: 'grace' });
    assert({
      given: 'a newcomer admitted by @grace’s invitation',
      should: 'name @grace above the welcome and still lead to a first Round',
      actual: [
        view.textContent().includes('@grace invited you to Daisy'),
        view.has('heading', 'Welcome to Daisy, ada-byron', { level: 1 }),
        view.attribute('link', 'Find your first round', 'href'),
      ],
      expected: [true, true, lobbyHref],
    });
  });

  test('a member in a Room is shown the way back first', () => {
    const view = hero({
      kind: 'room',
      room: {
        id: 'b'.repeat(24),
        title: 'Tuesday night',
        phase: 'live',
        href: roomHref,
      },
    });
    assert({
      given: 'a member whose Room is live',
      should: 'title the hero with the Room and lead with Return to room',
      actual: [
        view.has('heading', 'Tuesday night', { level: 1 }),
        view.textContent().includes('In progress'),
        hrefs(view),
      ],
      expected: [true, true, [roomHref, lobbyHref]],
    });
  });

  test('a member invited to a Room is shown it and its host', () => {
    const roomId = 'c'.repeat(24);
    const view = hero({
      kind: 'invitation',
      invitation: {
        roomId,
        title: 'Friday practice',
        inviter: 'grace',
        seat: 'judge',
      },
    });
    assert({
      given: 'an open invitation to judge in a host’s Room',
      should: 'name the host and the seat, title the Room and lead to it',
      actual: [
        view.textContent().includes('@grace invited you to judge'),
        view.has('heading', 'Friday practice', { level: 1 }),
        view.attribute('link', 'Go to the room', 'href'),
      ],
      expected: [true, true, `/rooms/${roomId}`],
    });
  });

  test('a fresh result leads to its page', () => {
    const roundId = 'd'.repeat(24);
    const view = hero({
      kind: 'result',
      round: {
        roundId,
        completedAt: '2026-11-29T12:00:00.000Z',
        resolution: 'This house would abolish homework',
        result: 'loss',
      },
    });
    assert({
      given: 'a Round the member lost yesterday',
      should: 'say the result, title the resolution and lead to the result',
      actual: [
        view.textContent().includes('Your last round · Lost'),
        view.has('heading', 'This house would abolish homework', {
          level: 1,
        }),
        view.attribute('link', 'See the result', 'href'),
      ],
      expected: [true, true, `/rounds/${roundId}`],
    });
  });
});
