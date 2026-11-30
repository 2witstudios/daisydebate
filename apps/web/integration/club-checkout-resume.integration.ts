import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createId } from '@paralleldrive/cuid2';
import { withClub } from './club-manager.test-support';

setupRitewayBun();

test("an unpaid club's Checkout resumes at the seats its newest purchase chose (LAUNCH-19.3)", async () => {
  await withClub(async ({ sql, database, owner, organizationId }) => {
    const [clock] =
      await sql`select date_trunc('milliseconds', clock_timestamp()) as now`;
    const now = (clock!.now as Date).getTime();
    const at = (offsetMs: number) => new Date(now + offsetMs).toISOString();
    const before = await database.clubSeatReads.seating(owner, organizationId);
    await sql`insert into billing_purchases(id,organization_id,quantity,mode,price_id,return_origin,admitted_at,state)
      values(${createId()},${organizationId},2,'test','price_club','https://daisy.example',${at(-3_600_000)},${{ kind: 'abandoned', abandonedAt: at(-3_000_000) }})`;
    await sql`insert into billing_purchases(id,organization_id,quantity,mode,price_id,return_origin,admitted_at,state)
      values(${createId()},${organizationId},5,'test','price_club','https://daisy.example',${at(-60_000)},${{ kind: 'admitted' }})`;
    const after = await database.clubSeatReads.seating(owner, organizationId);
    assert({
      given:
        'a club with no purchase, then an abandoned 2-seat and a newer 5-seat purchase',
      should: 'read no chosen count, then the newest purchase quantity',
      actual: [before?.plan.chosenSeatCount, after?.plan.chosenSeatCount],
      expected: [null, 5],
    });
  });
});
