import { mock } from 'bun:test';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { renderAccessible } from '../../test-support/rendered/accessible';
import { noAction, seatsView } from './club-view.test-support';

setupRitewayBun();
const navigation = await import('next/navigation');
mock.module('next/navigation', () => ({
  ...navigation,
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
}));
const { ClubSeatsPage } = await import('./seats-page');

const render = (
  filter: 'everyone' | 'youth' | 'open' | 'invited' = 'everyone',
  view = seatsView,
) =>
  renderAccessible(
    <ClubSeatsPage view={view} filter={filter} action={noAction} />,
  );

/** The value a form posts for one field. */
const posted = (form: Element, field: string) =>
  (
    (form as HTMLFormElement).elements.namedItem(
      field,
    ) as HTMLInputElement | null
  )?.value;

test('the seats board counts filled, invited and empty seats and filters by ladder', () => {
  const view = render();
  const text = view.textContent();
  const filters = view.within('navigation', 'Filter members');
  assert({
    given: '8 seats held and 2 invitations on a 14-seat plan',
    should: 'show the tally, the monthly total and every filter with its count',
    actual: [
      text.includes('8 of 14'),
      text.includes('2 invited · 4 empty'),
      text.includes('$140'),
      filters.names('link'),
      filters.attribute('link', 'Youth · 6', 'href'),
    ],
    expected: [
      true,
      true,
      true,
      ['Everyone · 11', 'Youth · 6', 'Open · 2', 'Invited · 2'],
      '/clubs/cccccccccccccccccccccccc/seats?show=youth',
    ],
  });
  assert({
    given: 'the Invited filter',
    should: 'list only the invitations, with resend and cancel',
    actual: [
      render('invited').textContent().includes('Sam Rivera'),
      render('invited').textContent().includes('rosa.j@lakeside.edu'),
      render('invited').has(
        'button',
        'Cancel the invite to rosa.j@lakeside.edu',
      ),
      render('invited').count('button', 'Resend'),
    ],
    expected: [false, true, true, 2],
  });
  assert({
    given: 'the Open filter',
    should: 'list only Open seat holders',
    actual: [
      render('open').textContent().includes('Leo Castillo'),
      render('open').textContent().includes('Theo Haddad'),
    ],
    expected: [true, false],
  });
});

test('empty seats get their band, and the invite form posts an email', () => {
  const full = render('everyone', {
    ...seatsView,
    plan: { ...seatsView.plan, seatCount: 10, monthlyTotalMinor: 10000 },
  });
  // Rendered last: a view reads labels through the one live document.
  const view = render();
  const invite = view.within('form', 'Invite to a seat');
  assert({
    given: 'a plan with 4 empty seats, and one with none',
    should: 'show the empty-seats band only when there are empty seats',
    actual: [
      view.textContent().includes('4 empty seats'),
      view.textContent().includes('You pay for 14.'),
      full.textContent().includes('empty seats'),
    ],
    expected: [true, true, false],
  });
  assert({
    given: 'the invite form',
    should: 'post an email as an invite command',
    actual: [
      posted(view.get('form', 'Invite to a seat'), 'kind'),
      invite.attribute('textbox', 'Email', 'type'),
      invite.has('button', 'Send invitation'),
    ],
    expected: ['invite', 'email', true],
  });
  assert({
    given: 'the invite section',
    should:
      'tell the manager that someone new signs up from the email and the seat lets them in (LAUNCH-19.9)',
    actual: view
      .within('region', 'Invite a student')
      .textContent()
      .includes('accepting the seat lets them in'),
    expected: true,
  });
});

test('moving or removing a seat says Premium ends at the end of today (UTC)', () => {
  const view = render();
  const text = view.textContent();
  assert({
    given: 'a seat holder’s Move and Remove controls',
    should:
      'offer members without a seat or someone new, and name the end-of-day consequence',
    actual: [
      text.includes('Move Theo Haddad’s seat to'),
      text.includes('Nia Okafor'),
      text.includes('Someone new: invite by email'),
      text.includes(
        'Theo Haddad stays a member and keeps their ratings and Rounds, and drops to the free plan at the end of today (UTC).',
      ),
      text.includes('No charge for moving a seat.'),
      view.count('button', 'Remove seat'),
    ],
    expected: [true, true, true, true, true, 8],
  });
  assert({
    given: 'a member without a seat while seats are free',
    should: 'offer to give them a seat',
    actual: view.has('button', 'Give a seat'),
    expected: true,
  });
});

test('a seat the paid count no longer covers says so; an unpaid plan points to Billing', () => {
  const view = {
    ...seatsView,
    plan: { ...seatsView.plan, state: 'none' as const },
    seats: seatsView.seats.map((seat, index) =>
      index === 0 ? { ...seat, funded: false } : seat,
    ),
  };
  const text = render('everyone', view).textContent();
  assert({
    given: 'an unfunded seat on an unpaid plan',
    should: 'mark the seat and send the manager to Billing',
    actual: [
      text.includes('Not covered by the seat count'),
      text.includes(
        'Pay for seats in Billing, then invite your students here.',
      ),
    ],
    expected: [true, true],
  });
});

test('before the first paid period the board asks for payment, never an invitation it would refuse (LAUNCH-19.5)', () => {
  const unpaid = (state: 'none' | 'starting') =>
    render('everyone', {
      ...seatsView,
      plan: { ...seatsView.plan, state, seatCount: 0, monthlyTotalMinor: 0 },
      seats: [],
      invitations: [],
    });
  const none = unpaid('none');
  const starting = unpaid('starting');
  assert({
    given:
      'a club that has not paid, then one whose payment is being confirmed',
    should:
      'offer Pay for seats (or say it is confirming), with no invite form, Add seats, $0 or 0 of 0',
    actual: [none, starting].map((view) => [
      view.textContent().includes('Pay for seats'),
      view.textContent().includes('Your payment is being confirmed.'),
      view.textContent().includes('Send invitation'),
      view.textContent().includes('Add seats'),
      view.textContent().includes('$0'),
      view.textContent().includes('0 of 0'),
    ]),
    expected: [
      [true, false, false, false, false, false],
      [false, true, false, false, false, false],
    ],
  });
});

test('a waiting manager of a paid club lets themselves in before giving seats (ADR 0974)', () => {
  const view = renderAccessible(
    <ClubSeatsPage
      view={seatsView}
      filter="everyone"
      action={noAction}
      waiting
    />,
  );
  assert({
    given: 'a paid club whose manager still waits at the gate',
    should:
      'offer Enter Daisy and no seat or invitation control the member-only commands would refuse',
    actual: [
      view.has('button', 'Enter Daisy'),
      view.textContent().includes('Send invitation'),
      view.textContent().includes('Move seat'),
      view.has('form', 'Give Nia Okafor a seat'),
      view.has('form', 'Remove Sam Rivera’s seat'),
      view.has('form', 'Resend to rosa.j@lakeside.edu'),
    ],
    expected: [true, false, false, false, false, false],
  });
});

test('a paid club holds a Round in the official lobby that fits each ladder (LAUNCH-19.10)', () => {
  const rounds = [
    {
      ladders: ['youth' as const],
      lobby: { id: 'y'.repeat(24), name: 'Youth' },
    },
    { ladders: ['open' as const], lobby: { id: 'o'.repeat(24), name: 'Open' } },
  ];
  const paid = renderAccessible(
    <ClubSeatsPage
      view={seatsView}
      filter="everyone"
      action={noAction}
      rounds={rounds}
    />,
  );
  const waiting = renderAccessible(
    <ClubSeatsPage
      view={seatsView}
      filter="everyone"
      action={noAction}
      rounds={rounds}
      waiting
    />,
  );
  const panel = paid.within('region', 'Hold a Round');
  assert({
    given:
      'a paid club with Youth and Open seat holders, then its manager still waiting',
    should:
      'link each ladder to a Room in its official lobby, naming its holders, and offer nothing before admission',
    actual: [
      panel.attribute('link', 'Open a Youth Room', 'href'),
      panel.attribute('link', 'Open an Open Room', 'href'),
      panel.textContent().includes('@sam'),
      panel.textContent().includes('@leo'),
      waiting.has('region', 'Hold a Round'),
    ],
    expected: [
      `/play/room?lobby=${'y'.repeat(24)}`,
      `/play/room?lobby=${'o'.repeat(24)}`,
      true,
      true,
      false,
    ],
  });
});

test('one lobby admitting anyone holds the whole squad in one Room (LAUNCH-19.10)', () => {
  const view = renderAccessible(
    <ClubSeatsPage
      view={seatsView}
      filter="everyone"
      action={noAction}
      rounds={[
        {
          ladders: ['youth', 'open'],
          lobby: { id: 'a'.repeat(24), name: 'Daisy' },
        },
      ]}
    />,
  );
  const panel = view.within('region', 'Hold a Round');
  assert({
    given: 'Youth and Open both resolving to one lobby',
    should: 'offer one Room naming every holder',
    actual: [
      panel.all('link').length,
      panel.attribute('link', 'Open a Room', 'href'),
      panel.textContent().includes('@sam') &&
        panel.textContent().includes('@leo'),
    ],
    expected: [1, `/play/room?lobby=${'a'.repeat(24)}`, true],
  });
});
