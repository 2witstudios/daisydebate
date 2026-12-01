import { createId } from '@paralleldrive/cuid2';
import { requireTestServices } from '@daisy/config';
import { drizzle } from 'drizzle-orm/bun-sql';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { readAiJudgeTrialFacts } from '../src/ai-judge-trial-read';
import { withFixture } from './constraint-helpers';

setupRitewayBun();
requireTestServices(process.env);

const reservedAt = new Date('2026-11-01T00:00:00.000Z');

test('the AI judge trial read answers only the host, and only for a held free judge (DEC-515)', async () => {
  await withFixture(process.env.TEST_DATABASE_URL!, async (fixture) => {
    const host = await fixture.actor();
    const guest = await fixture.actor();
    const spent = await fixture.round({ created_by_actor_id: host });
    const released = await fixture.round({ created_by_actor_id: host });
    const paid = await fixture.round({ created_by_actor_id: host });
    const judge = (
      roundId: string,
      source: Record<string, string>,
      state: Record<string, string>,
    ) =>
      fixture.insert('usage_reservations', {
        id: createId(),
        actor_id: host,
        round_id: roundId,
        kind: 'casual_ai_judge',
        reserved_at: reservedAt,
        source,
        state,
      });
    await judge(spent, { kind: 'lifetime' }, { kind: 'reserved' });
    await judge(
      released,
      { kind: 'lifetime' },
      { kind: 'released', releasedAt: '2026-11-01T00:05:00.000Z' },
    );
    await judge(
      paid,
      {
        kind: 'beta',
        startsAt: '2026-11-01T00:00:00.000Z',
        endsAt: '2026-12-01T00:00:00.000Z',
      },
      { kind: 'reserved' },
    );
    const tx = drizzle({ client: fixture.sql });
    const read = (actorId: string, roundId: string) =>
      readAiJudgeTrialFacts(tx, { actorId, roundId });
    assert({
      given:
        'the host of a casual Round holding its free judge, a released free judge, a Premium-sourced judge, a guest of the first Round and a Round that does not exist',
      should:
        'say the trial was spent only on the first, and answer nobody but the host',
      actual: [
        await read(host, spent),
        (await read(host, released))?.spentHere,
        (await read(host, paid))?.spentHere,
        await read(guest, spent),
        await read(host, createId()),
      ],
      expected: [
        { casual: true, completed: false, youth: false, spentHere: true },
        false,
        false,
        null,
        null,
      ],
    });
  });
});
