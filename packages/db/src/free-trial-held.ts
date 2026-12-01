import {
  usageHoldingStates,
  usageKinds,
  type UsageKind,
} from '@daisy/protocol/billing';
import { sql, type SQL } from 'drizzle-orm';
import { listedWord, listedWords } from './lifecycle-sql';

/**
 * Whether the `usage_reservations` row named `reservation` is a free-trial
 * use (DEC-515, ADR 0941) that still counts: held from the lifetime source,
 * in a holding state. A released reservation gave its trial back.
 */
export const freeTrialUse = (reservation: SQL): SQL =>
  sql`${reservation}.source->>'kind'='lifetime'
      and ${reservation}.state->>'kind' in ${listedWords(usageHoldingStates, usageHoldingStates)}`;

/**
 * Whether `actor`'s free trial of `kind` is held against Round `round`: its
 * lifetime reservation there still counts. The one spelling of "this Round
 * was their free one", read by Round analysis, the AI judge trial and the
 * trial-used notification. The alias is its own.
 */
export const freeTrialHeld = (kind: UsageKind, actor: SQL, round: SQL): SQL =>
  sql`exists(select 1 from usage_reservations free_trial
    where free_trial.actor_id=${actor} and free_trial.round_id=${round}
      and free_trial.kind=${listedWord(usageKinds, kind)}
      and ${freeTrialUse(sql.raw('free_trial'))})`;
