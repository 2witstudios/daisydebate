import { usageKinds } from '@daisy/protocol/billing';
import { sql } from 'drizzle-orm';
import type { PrivacyAdopter } from './privacy/contracts';
import { run, query } from './raw-rows';
import { z } from 'zod';

/** DEC-316: allowance identity belongs to this account, never a future signup. */
export const usagePrivacyAdopter: PrivacyAdopter = {
  id: 'usage',
  phase: 'after-close',
  erase: async (tx, subject) => {
    // Closure already holds the canonical account fence. A stale worker cannot
    // admit or dispatch, and late provider accounting cannot recreate this row.
    await run(
      tx,
      sql`delete from usage_reservations where actor_id=${subject.actorId}`,
    );
  },
  export: async (tx, subject) => {
    const rows = await query(
      tx,
      z.object({
        id: z.string(),
        round_id: z.string(),
        kind: z.enum(usageKinds),
        source: z.json(),
        state: z.json(),
        reserved_at: z.string(),
      }),
      sql`select id,round_id,kind,source,state,
      to_char(reserved_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as reserved_at
      from usage_reservations where actor_id=${subject.actorId} order by reserved_at,id`,
    );
    return { usage_reservations: rows };
  },
};
