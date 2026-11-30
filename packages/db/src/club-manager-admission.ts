import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { createAppError } from '@daisy/errors';
import { idSchema } from '@daisy/protocol/primitives';
import { decideBetaAccessChange } from '@daisy/protocol/beta-access';
import {
  subscriptionEvidenceSchema,
  type SubscriptionEvidence,
} from '@daisy/protocol/billing';
import type { ClubManagerAdmission } from '@daisy/protocol/club-manager-admission';
import { loadAuthorizationAccount } from './authorization';
import { writeBetaAccessChange } from './beta-access-change';
import { lockClub, lockOwnerBillingRows } from './billing-owner-lock';
import type { BoundedTransaction } from './bounded-transaction';
import { readDatabaseTime } from './database-clock';
import { lockOpenAccount } from './lock-open-account';
import { query } from './raw-rows';

/** What the application decides a manager's admission from, read under the fences. */
type ClubManagerAdmissionFacts = {
  readonly managerUserId: string;
  readonly evidence: SubscriptionEvidence | null;
  readonly now: string;
  readonly account: {
    readonly verified: boolean;
    readonly erased: boolean;
    readonly restricted: boolean;
    readonly state: string | null;
    readonly ageBand: string | null;
  };
};

/**
 * A paid club admits its waiting manager (ADR 0974, DEC-568). The manager's
 * account fence comes first, then the club's row and billing rows, the
 * order every club write keeps. The application decides from the facts read
 * under them; an admission goes through the gate's one transition and
 * writer under the principal `club:<organisationId>`, nothing else.
 */
export function createClubManagerAdmission(input: {
  readonly run: BoundedTransaction;
  readonly nextId: () => string;
}) {
  return {
    admit(
      subject: { readonly userId: string },
      organizationId: string,
      decide: (facts: ClubManagerAdmissionFacts) => ClubManagerAdmission,
    ): Promise<ClubManagerAdmission | { readonly kind: 'not-found' }> {
      if (
        !idSchema.safeParse(subject.userId).success ||
        !idSchema.safeParse(organizationId).success
      )
        throw createAppError('VALIDATION');
      return input.run(async (tx) => {
        await lockOpenAccount(tx, subject.userId);
        // Someone else's club answers as missing and is never locked: the
        // owner is read first without a lock, then held and read again.
        const [unlocked] = await query(
          tx,
          z.object({ owner_user_id: z.string().nullable() }),
          sql`select owner_user_id from organizations where id=${organizationId}`,
        );
        if (unlocked?.owner_user_id !== subject.userId)
          return { kind: 'not-found' } as const;
        const club = await lockClub(tx, organizationId, subject.userId);
        if (!club || club.closed || club.ownerUserId !== subject.userId)
          return { kind: 'not-found' } as const;
        const { subscription } = await lockOwnerBillingRows(tx, {
          kind: 'organization',
          organizationId,
        });
        const [user] = await query(
          tx,
          z.object({ email_verified: z.boolean() }),
          sql`select email_verified from users where id=${subject.userId}`,
        );
        const account = await loadAuthorizationAccount(tx, subject.userId);
        if (!user || !account) throw createAppError('AUTHORIZATION');
        const decision = decide({
          managerUserId: club.ownerUserId,
          evidence: subscription
            ? subscriptionEvidenceSchema.parse(subscription.evidence)
            : null,
          now: (await readDatabaseTime(tx)).toISOString(),
          account: {
            verified: user.email_verified,
            erased: account.erased,
            restricted: account.restricted,
            state: account.beta?.state ?? null,
            ageBand: account.ageBand,
          },
        });
        if (decision.kind !== 'admit') return decision;
        const change = decideBetaAccessChange({
          current: account.beta,
          desired: 'approved',
          expectedRevision: account.beta?.revision ?? 0,
          ageAdmitted: true,
        });
        // The decision passed on this fence, so only a waiting account reaches here.
        if (change.kind !== 'changed') throw createAppError('CONFLICT');
        await writeBetaAccessChange(tx, {
          userId: subject.userId,
          change,
          eventId: input.nextId(),
          commandId: null,
          principal: `club:${organizationId}`,
        });
        return decision;
      });
    },
  };
}
