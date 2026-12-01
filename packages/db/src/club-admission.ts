import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { createAppError } from '@daisy/errors';
import {
  betaAccessStates,
  decideBetaAccessChange,
} from '@daisy/protocol/beta-access';
import { listedWord } from './lifecycle-sql';
import { loadAuthorizationAccount } from './authorization';
import { writeBetaAccessChange } from './beta-access-change';
import { query } from './raw-rows';
import type { Tx } from './tx';

/** The account facts a club admission is decided on, read under the account's fence. */
export type ClubAdmissionAccount = {
  readonly verified: boolean;
  readonly erased: boolean;
  readonly restricted: boolean;
  readonly state: string | null;
  readonly ageBand: string | null;
};

/** Reads the facts; the caller already holds the account's fence. */
export async function readClubAdmissionAccount(
  tx: Tx,
  userId: string,
): Promise<ClubAdmissionAccount> {
  const [user] = await query(
    tx,
    z.object({ email_verified: z.boolean() }),
    sql`select email_verified from users where id=${userId}`,
  );
  const account = await loadAuthorizationAccount(tx, userId);
  if (!user || !account) throw createAppError('AUTHORIZATION');
  return {
    verified: user.email_verified,
    erased: account.erased,
    restricted: account.restricted,
    state: account.beta?.state ?? null,
    ageBand: account.ageBand,
  };
}

/**
 * How many members a club has let in through its seats: its `club:<id>`
 * admissions of anyone but its manager (ADR 0977). Read under the club row
 * lock, so concurrent accepts count in turn.
 */
export async function readSeatAdmissions(
  tx: Tx,
  club: { readonly id: string; readonly ownerUserId: string },
): Promise<number> {
  const [row] = await query(
    tx,
    z.object({ admitted: z.number() }),
    sql`select count(*)::int as admitted from account_access_events
      where principal=${`club:${club.id}`} and to_state=${listedWord(betaAccessStates, 'approved')}
        and user_id<>${club.ownerUserId}`,
  );
  return row?.admitted ?? 0;
}

/**
 * A paid club lets an account in (ADR 0974): the gate's own transition and
 * writer under the principal `club:<organisation id>`, nothing else. The
 * application has decided to admit on facts read under this same fence, so
 * only a waiting account reaches here.
 */
export async function admitThroughGate(
  tx: Tx,
  input: {
    readonly userId: string;
    readonly organizationId: string;
    readonly eventId: string;
  },
): Promise<void> {
  const account = await loadAuthorizationAccount(tx, input.userId);
  const change = decideBetaAccessChange({
    current: account?.beta ?? null,
    desired: 'approved',
    expectedRevision: account?.beta?.revision ?? 0,
    ageAdmitted: true,
  });
  if (change.kind !== 'changed') throw createAppError('CONFLICT');
  await writeBetaAccessChange(tx, {
    userId: input.userId,
    change,
    eventId: input.eventId,
    commandId: null,
    principal: `club:${input.organizationId}`,
  });
}
