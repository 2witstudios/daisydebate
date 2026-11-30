import { assert, setupRitewayBun, test } from 'riteway/bun';
import { invitationEndedHref } from './accept-form';

setupRitewayBun();

test('a refused Accept that ends the offer keeps the page’s own next (ISSUE-1585)', () => {
  assert({
    given: 'a waiting account sent to /beta from a club invitation’s page',
    should: 'return to /beta with that next and the ended notice',
    actual: invitationEndedHref('/clubs/invitations/abc.def'),
    expected: '/beta?next=%2Fclubs%2Finvitations%2Fabc.def&invitation=ended',
  });
});
