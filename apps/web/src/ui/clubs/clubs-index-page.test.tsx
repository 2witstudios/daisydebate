import { mock } from 'bun:test';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { renderAccessible } from '../../test-support/rendered/accessible';
import { noAction } from './club-view.test-support';

setupRitewayBun();
const navigation = await import('next/navigation');
mock.module('next/navigation', () => ({
  ...navigation,
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
}));
const { ClubsIndexPage } = await import('./clubs-index-page');
const id = (letter: string) => letter.repeat(24);
const hrefs = (view: ReturnType<typeof renderAccessible>) =>
  view.all('link').map((link) => link.getAttribute('href'));

test('Your clubs leads a manager to each club and to Start a club (LAUNCH-19.6)', () => {
  const view = renderAccessible(
    <ClubsIndexPage
      view={{
        clubs: [
          { id: id('a'), name: 'Lakeside Debate', kind: 'school' },
          { id: id('b'), name: 'The Okafors', kind: 'family' },
        ],
        seat: null,
        startable: true,
      }}
    />,
  );
  assert({
    given: 'a manager of two clubs where Club can be sold',
    should: 'list each club with its seats and billing, and offer Start a club',
    actual: [
      view.within('list', 'Clubs you manage').all('listitem').length,
      hrefs(view),
      view.textContent().includes('School or club'),
    ],
    expected: [
      2,
      [
        '/clubs/new',
        `/clubs/${id('a')}/seats`,
        `/clubs/${id('a')}/billing`,
        `/clubs/${id('b')}/seats`,
        `/clubs/${id('b')}/billing`,
      ],
      true,
    ],
  });
});

test('with no club, one action; where Club is not sold, a plain sentence; a held seat is named', () => {
  const empty = (startable: boolean) =>
    renderAccessible(
      <ClubsIndexPage
        view={{
          clubs: [],
          seat: {
            id: 'n'.repeat(24),
            club: 'Northside Debate',
            manager: 'Ms Rivera',
          },
          startable,
        }}
      />,
    );
  assert({
    given: 'no managed club, a seat from Northside Debate, Club sold then not',
    should:
      'offer only Start a club, or say Club cannot be bought, and name the seat',
    actual: [true, false].map((startable) => {
      const view = empty(startable);
      return [
        hrefs(view),
        view.textContent().includes('Club seats cannot be bought right now.'),
        view.textContent().includes('a seat from Northside Debate'),
      ];
    }),
    expected: [
      [['/clubs/new', '/settings/billing'], false, true],
      [['/settings/billing'], true, true],
    ],
  });
});

test('a seat holder can leave the club, its consequence said first (LAUNCH-19.12)', () => {
  const view = renderAccessible(
    <ClubsIndexPage
      view={{
        clubs: [],
        seat: {
          id: 'n'.repeat(24),
          club: 'Northside Debate',
          manager: 'Ms Rivera',
        },
        startable: true,
      }}
      leaveAction={noAction}
    />,
  );
  assert({
    given: 'a member holding a seat from Northside Debate',
    should:
      'offer Leave Northside Debate and say the seat Premium ends today (UTC)',
    actual: [
      view.has('button', 'Leave Northside Debate'),
      view.textContent().includes('ends at the end of today (UTC)'),
    ],
    expected: [true, true],
  });
});

test('a manager holding a seat in their own club is led to free it on Seats (LAUNCH-19.12)', () => {
  const id = 'n'.repeat(24);
  const view = renderAccessible(
    <ClubsIndexPage
      view={{
        clubs: [{ id, name: 'Northside Debate', kind: 'school' }],
        seat: { id, club: 'Northside Debate', manager: 'Ms Rivera' },
        startable: true,
      }}
    />,
  );
  assert({
    given: 'the manager of Northside Debate holding one of its seats',
    should: 'offer no leave, and link to freeing the seat on Seats',
    actual: [
      view.has('button', 'Leave Northside Debate'),
      view.attribute('link', 'Free your seat on Seats', 'href'),
    ],
    expected: [false, `/clubs/${id}/seats`],
  });
});
