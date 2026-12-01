import { grantScopeKinds, membershipStatuses } from '@daisy/protocol/lobby';
import { listedWord } from '../lifecycle-sql';
import { sql } from 'drizzle-orm';
import {
  applyOrganizationWrites,
  type OrganizationWrite,
} from './organization-writes';
import type { Tx } from '../tx';
import { query } from '../raw-rows';
import { z } from 'zod';

/**
 * Tab's published transition for a Club seat holder (ADR 0148): accepting a
 * seat makes the person an active member of the club. It is written through
 * Tab's own organisation write vocabulary and applier, as Tab's `respond`
 * would: a (re)activation joins now, so the membership-period trigger opens
 * a fresh period, and the organisation's version advances. An active member
 * is left as they are. The caller holds the club row lock and its scope.
 */
export async function activateSeatMembership(
  tx: Tx,
  input: {
    readonly organizationId: string;
    readonly userId: string;
    readonly now: string;
  },
): Promise<void> {
  const [organization] = await query(
    tx,
    z.object({ version: z.int() }),
    sql`select version from organizations where id=${input.organizationId}`,
  );
  const [membership] = await query(
    tx,
    z.object({ status: z.enum(membershipStatuses), version: z.int() }),
    sql`select status, version from memberships
      where organization_id=${input.organizationId} and user_id=${input.userId}`,
  );
  if (!organization || membership?.status === 'active') return;
  const version = Number(organization.version);
  const writes: OrganizationWrite[] = [
    {
      table: 'organizations',
      op: 'update',
      id: input.organizationId,
      set: { version: version + 1 },
    },
    membership
      ? {
          table: 'memberships',
          op: 'update',
          key: { organizationId: input.organizationId, userId: input.userId },
          set: {
            status: 'active',
            joinedAt: input.now,
            endedAt: null,
            version: Number(membership.version) + 1,
          },
        }
      : {
          table: 'memberships',
          op: 'insert',
          row: {
            organizationId: input.organizationId,
            userId: input.userId,
            status: 'active',
            joinedAt: input.now,
          },
        },
    { table: 'users', op: 'update', id: input.userId, increment: 'version' },
  ];
  await applyOrganizationWrites(tx, writes, {
    organizationId: input.organizationId,
    subjectUserId: input.userId,
  });
}

/**
 * Tab's published transition for a Club seat holder who leaves the club
 * (LAUNCH-19.12): the membership ends and the member's own organisation
 * grants are revoked in the same step, as Tab's `end-membership` does, through
 * Tab's write vocabulary and applier; the organisation's version advances.
 * A membership that is not active is left as it is. The caller holds the
 * club row lock and its scope, and has refused the owner.
 */
export async function endSeatMembership(
  tx: Tx,
  input: {
    readonly organizationId: string;
    readonly userId: string;
    readonly now: string;
  },
): Promise<void> {
  const [organization] = await query(
    tx,
    z.object({ version: z.int() }),
    sql`select version from organizations where id=${input.organizationId}`,
  );
  const [membership] = await query(
    tx,
    z.object({ status: z.enum(membershipStatuses), version: z.int() }),
    sql`select status, version from memberships
      where organization_id=${input.organizationId} and user_id=${input.userId}`,
  );
  if (!organization || membership?.status !== 'active') return;
  const grants = await query(
    tx,
    z.object({ id: z.string() }),
    sql`select id from grants
      where organization_id=${input.organizationId} and user_id=${input.userId}
        and scope_kind=${listedWord(grantScopeKinds, 'organization')} and revoked_at is null`,
  );
  const writes: OrganizationWrite[] = [
    {
      table: 'organizations',
      op: 'update',
      id: input.organizationId,
      set: { version: Number(organization.version) + 1 },
    },
    {
      table: 'memberships',
      op: 'update',
      key: { organizationId: input.organizationId, userId: input.userId },
      set: {
        status: 'ended',
        endedAt: input.now,
        version: Number(membership.version) + 1,
      },
    },
    ...grants.map((grant): OrganizationWrite => ({
      table: 'grants',
      op: 'update',
      id: String(grant.id),
      set: { revokedAt: input.now, revokedByUserId: input.userId },
    })),
    { table: 'users', op: 'update', id: input.userId, increment: 'version' },
  ];
  await applyOrganizationWrites(tx, writes, {
    organizationId: input.organizationId,
    subjectUserId: input.userId,
  });
}
