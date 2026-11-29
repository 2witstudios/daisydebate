import { SQL } from 'bun';
import { resolve } from 'node:path';
import { idSchema } from '@daisy/protocol/primitives';
import { requireLaunchSlot } from './room-launch-slot';

/**
 * Streams whether a reconcile pass holds one Round's media session, one JSON
 * line per change (FAST-7): the floor journey presses while a full pass is in
 * flight and needs to know that it is. Reads one row; never writes. Test-only.
 */
if (import.meta.main) {
  requireLaunchSlot(resolve(import.meta.dir, '../../../..'), process.env);
  const roundId = idSchema.parse(Bun.argv[2]);
  const sql = new SQL(process.env.E2E_DATABASE_URL!, { max: 1 });
  let last = '';
  process.stdin.on('close', () => process.exit(0));
  process.stdin.resume();
  for (;;) {
    const [row] = (await sql`
      select reconcile_owner is not null and reconcile_lease_until > clock_timestamp() as held
      from media_sessions where round_id = ${roundId} and ended_at is null
    `) as { held: boolean }[];
    const line = JSON.stringify({ held: row?.held === true });
    if (line !== last) {
      process.stdout.write(`${line}\n`);
      last = line;
    }
    await Bun.sleep(5);
  }
}
