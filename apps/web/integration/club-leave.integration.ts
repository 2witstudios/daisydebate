import { assert, setupRitewayBun, test } from 'riteway/bun';
import { withClub } from './club-manager.test-support';

setupRitewayBun();

test('a seat holder leaves the club: seat freed, Premium to the end of the UTC day, membership ended; the manager cannot leave (LAUNCH-19.12)', async () => {
  await withClub(
    async ({ sql, owner, organizationId, seats, post, person, answerPost }) => {
      const holder = await person();
      await post({ kind: 'invite', email: holder.email });
      const [invitation] =
        await sql`select id from club_seat_invitations where organization_id=${organizationId}`;
      await answerPost(holder, invitation!.id as string, 'accept');
      const left = await seats.leave(holder, organizationId);
      const again = await seats.leave(holder, organizationId);
      const manager = await seats.leave(owner, organizationId);
      const [facts] = await sql`select
          (select count(*)::int from club_seats where organization_id=${organizationId} and user_id=${holder.userId}) as seats,
          (select status from memberships where organization_id=${organizationId} and user_id=${holder.userId}) as membership,
          (select count(*)::int from account_entitlement_grants
             where organization_id=${organizationId} and user_id=${holder.userId}
               and expires_at > date_trunc('day', now() at time zone 'utc') at time zone 'utc' + interval '1 day') as beyond_today,
          (select status from memberships where organization_id=${organizationId} and user_id=${owner.userId}) as manager_membership`;
      assert({
        given:
          'a seat holder leaving, then leaving again, then the manager trying to leave',
        should:
          'free the seat and end the membership with Premium kept only to the end of today (UTC), refuse a second leave, and refuse the manager',
        actual: [left, again, manager, { ...facts }],
        expected: [
          { kind: 'changed' },
          { kind: 'refused', reason: 'not-seated' },
          { kind: 'refused', reason: 'manager-cannot-leave' },
          {
            seats: 0,
            membership: 'ended',
            beyond_today: 0,
            manager_membership: 'active',
          },
        ],
      });
    },
  );
});
