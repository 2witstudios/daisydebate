import { assert, setupRitewayBun, test } from 'riteway/bun';
import { withClub } from './club-manager.test-support';

setupRitewayBun();

/** An account waiting at the invite gate, at an age the gate admits. */
const waiting = async (
  sql: Parameters<Parameters<typeof withClub>[0]>[0]['sql'],
  userId: string,
  birthMonth = '2009-01',
) => {
  await sql`insert into account_age(user_id,birth_month,version,recorded_at) values(${userId},${birthMonth},1,now())`;
  await sql`insert into account_beta_access(user_id,state,requested_at,provenance) values(${userId},'pending',now(),'signup')`;
};

test('accepting a seat of a paid club lets a waiting invitee in, once (ADR 0974, LAUNCH-19.9)', async () => {
  await withClub(async ({ sql, organizationId, post, person, answerPost }) => {
    const invitee = await person();
    await waiting(sql, invitee.userId);
    await post({ kind: 'invite', email: invitee.email });
    const [invitation] =
      await sql`select id from club_seat_invitations where organization_id=${organizationId}`;
    const accepted = await answerPost(
      invitee,
      invitation!.id as string,
      'accept',
    );
    const [facts] =
      await sql`select (select state from account_beta_access where user_id=${invitee.userId}) as state,(select count(*)::int from club_seats where organization_id=${organizationId} and user_id=${invitee.userId}) as seats`;
    const events =
      await sql`select from_state, to_state, principal from account_access_events where user_id=${invitee.userId} and principal like 'club:%'`;
    assert({
      given: 'a waiting member aged 16-17 accepting a seat of a paid club',
      should:
        'take the seat and admit them through the gate writer under club:<id>, once',
      actual: [
        accepted.status,
        await accepted.json(),
        { ...facts },
        events.map((row: Record<string, unknown>) => ({ ...row })),
      ],
      expected: [
        200,
        { kind: 'changed' },
        { state: 'approved', seats: 1 },
        [
          {
            from_state: 'pending',
            to_state: 'approved',
            principal: `club:${organizationId}`,
          },
        ],
      ],
    });
  });
});

test('a waiting member cannot take a seat of an unpaid club: the invitation stays open (ADR 0977, LAUNCH-19.9)', async () => {
  await withClub(
    async ({ sql, organizationId, paid, post, person, answerPost }) => {
      const invitee = await person();
      await waiting(sql, invitee.userId, '1990-01');
      await post({ kind: 'invite', email: invitee.email });
      const [invitation] =
        await sql`select id from club_seat_invitations where organization_id=${organizationId}`;
      await sql`update billing_subscriptions set evidence=${{ ...paid, lifecycle: 'canceled' }} where organization_id=${organizationId}`;
      const accepted = await answerPost(
        invitee,
        invitation!.id as string,
        'accept',
      );
      const [facts] =
        await sql`select (select state from account_beta_access where user_id=${invitee.userId}) as state,(select count(*)::int from club_seats where organization_id=${organizationId} and user_id=${invitee.userId}) as seats,(select count(*)::int from club_seat_invitations where organization_id=${organizationId}) as invitations`;
      assert({
        given: 'a waiting adult accepting a seat after the club plan ended',
        should:
          'refuse by name, take no seat and leave the invitation open, so no one waits with a seat',
        actual: [await accepted.json(), { ...facts }],
        expected: [
          { kind: 'refused', reason: 'seat-not-paid-yet' },
          { state: 'pending', seats: 0, invitations: 1 },
        ],
      });
    },
  );
});

test('recycling a freed seat never lets in more members than the seats paid for (ADR 0977)', async () => {
  await withClub(async ({ sql, organizationId, post, person, answerPost }) => {
    const admitted: unknown[] = [];
    // The fixture's club pays for 2 seats: two members in turn take one and
    // are removed, then a third is offered the freed seat.
    for (let turn = 0; turn < 2; turn += 1) {
      const member = await person();
      await waiting(sql, member.userId, '1990-01');
      await post({ kind: 'invite', email: member.email });
      const [invitation] =
        await sql`select id from club_seat_invitations where organization_id=${organizationId}`;
      await answerPost(member, invitation!.id as string, 'accept');
      const [access] =
        await sql`select state from account_beta_access where user_id=${member.userId}`;
      admitted.push(access!.state);
      await post({ kind: 'remove', userId: member.userId });
    }
    const third = await person();
    await waiting(sql, third.userId, '1990-01');
    await post({ kind: 'invite', email: third.email });
    const [invitation] =
      await sql`select id from club_seat_invitations where organization_id=${organizationId}`;
    const answer = await answerPost(third, invitation!.id as string, 'accept');
    const [facts] =
      await sql`select (select state from account_beta_access where user_id=${third.userId}) as state,(select count(*)::int from club_seats where organization_id=${organizationId} and user_id=${third.userId}) as seats,(select count(*)::int from club_seat_invitations where organization_id=${organizationId}) as invitations`;
    assert({
      given:
        'a 2-seat paid club that has let two members in, then offers the freed seat to a third waiting member',
      should:
        'refuse the third its seat by name, take no seat and leave the invitation open: admissions never exceed the paid seats',
      actual: [admitted, await answer.json(), { ...facts }],
      expected: [
        ['approved', 'approved'],
        { kind: 'refused', reason: 'seat-admissions-spent' },
        { state: 'pending', seats: 0, invitations: 1 },
      ],
    });
  });
});
