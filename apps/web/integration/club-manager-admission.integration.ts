import { assert, setupRitewayBun, test } from 'riteway/bun';
import { subscriptionAccess } from '@daisy/auth/authorization';
import { decideClubManagerAdmission } from '@daisy/protocol/club-manager-admission';
import { withClub } from './club-manager.test-support';

setupRitewayBun();

/** The composition's decision over the facts the store reads under its fences. */
const admit = (
  database: Parameters<Parameters<typeof withClub>[0]>[0]['database'],
  subject: { readonly userId: string },
  organizationId: string,
) =>
  database.clubManagerAdmission.admit(subject, organizationId, (facts) =>
    decideClubManagerAdmission({
      subjectUserId: subject.userId,
      managerUserId: facts.managerUserId,
      paid:
        facts.evidence !== null &&
        subscriptionAccess(facts.evidence, facts.now).kind !== 'none',
      account: facts.account,
    }),
  );

test('a paid club admits its waiting manager through the gate, once (ADR 0974, LAUNCH-19.7)', async () => {
  await withClub(async ({ sql, database, owner, organizationId, person }) => {
    await sql`insert into account_age(user_id,birth_month,version,recorded_at) values(${owner.userId},'1990-01',1,now())`;
    await sql`insert into account_beta_access(user_id,state,requested_at,provenance) values(${owner.userId},'pending',now(),'signup')`;
    const stranger = await person();
    const refusedStranger = await admit(database, stranger, organizationId);
    const admitted = await admit(database, owner, organizationId);
    const again = await admit(database, owner, organizationId);
    const [access] =
      await sql`select state from account_beta_access where user_id=${owner.userId}`;
    const events =
      await sql`select from_state, to_state, principal from account_access_events where user_id=${owner.userId} and principal like 'club:%'`;
    assert({
      given:
        'a paid club, someone who does not manage it, then its waiting adult manager twice',
      should:
        'answer the stranger not found (no lock, no hint), admit the manager under club:<id> through the gate writer, and admit them once',
      actual: [
        refusedStranger,
        admitted,
        again,
        access!.state,
        events.map((row: Record<string, unknown>) => ({ ...row })),
      ],
      expected: [
        { kind: 'not-found' },
        { kind: 'admit' },
        { kind: 'refused', reason: 'not-waiting' },
        'approved',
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

test('a started but unpaid club admits no one (ADR 0974, LAUNCH-19.7)', async () => {
  await withClub(async ({ sql, database, owner, organizationId }) => {
    await sql`insert into account_age(user_id,birth_month,version,recorded_at) values(${owner.userId},'1990-01',1,now())`;
    await sql`insert into account_beta_access(user_id,state,requested_at,provenance) values(${owner.userId},'pending',now(),'signup')`;
    await sql`update billing_subscriptions set evidence=${{ lifecycle: 'incomplete', settlement: { kind: 'unpaid' } }} where organization_id=${organizationId}`;
    const answer = await admit(database, owner, organizationId);
    const [access] =
      await sql`select state from account_beta_access where user_id=${owner.userId}`;
    assert({
      given: 'the waiting manager of a club whose first invoice is not paid',
      should: 'refuse and leave them waiting',
      actual: [answer, access!.state],
      expected: [{ kind: 'refused', reason: 'not-paid' }, 'pending'],
    });
  });
});
