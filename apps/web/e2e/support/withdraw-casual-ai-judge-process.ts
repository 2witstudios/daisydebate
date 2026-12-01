import { SQL } from 'bun';
import { createId } from '@paralleldrive/cuid2';
import { validRules } from '@daisy/db/testing';
import { emptyRuntimeCheckpointFor } from '@daisy/protocol/round';

/**
 * Fixture-only write for the Node-driven proof: a member who holds no AI
 * judging. Beta approval always writes the casual AI judge grant, and only a
 * future billing lapse removes it, so its own slot withdraws one member's
 * grant directly. The free trial would still seat one AI judge (DEC-515), so
 * the member's trial is spent too: a held lifetime judge reservation on an
 * unstarted Round of their own, which nothing ever launches.
 */
if (import.meta.main) {
  const target = process.env.E2E_DATABASE_URL!;
  if (!new URL(target).pathname.endsWith('_e2e'))
    throw new Error('This write runs only against an E2E database');
  const username = Bun.argv[2]!;
  const sql = new SQL(target, { max: 1 });
  try {
    await sql.begin(async (tx) => {
      const [member] =
        await tx`select u.id as user_id,a.id as actor_id from users u join actors a on a.user_id=u.id
          where u.username=${username} and u.deleted_at is null`;
      if (!member) throw new Error('Expected a signed-up member');
      await tx`delete from account_entitlement_grants
        where entitlement = 'casual_ai_judge' and user_id = ${member.user_id}`;
      const [format] =
        await tx`select id,current_version as version from formats where id='freestyle'`;
      if (!format) throw new Error('Expected the reference format');
      const roundId = createId();
      await tx`insert into rounds ${tx({
        id: roundId,
        room_id: null,
        created_by_actor_id: member.actor_id,
        resolution: 'A spent free trial',
        format_id: format.id,
        format_version: format.version,
        competition_type: 'casual',
        rules_snapshot: validRules,
        runtime_state: emptyRuntimeCheckpointFor(validRules),
        status: 'opening',
      })}`;
      await tx`insert into usage_reservations ${tx({
        id: createId(),
        actor_id: member.actor_id,
        round_id: roundId,
        kind: 'casual_ai_judge',
        source: { kind: 'lifetime' },
        state: { kind: 'reserved' },
      })}`;
    });
  } finally {
    await sql.close();
  }
}
