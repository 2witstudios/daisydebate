import { runningRoundStatuses } from '@daisy/protocol/round';
import { idSchema } from '@daisy/protocol/primitives';
import { SQL } from 'bun';
import { createAppError } from '@daisy/errors';
import { z } from 'zod';
import { postgresInstantMs, query } from './raw-rows';
import { RUNTIME_SESSION } from './session-bounds';
import { subscribeWorkWakes } from './work-wake';

/** The only relations `daisy_media_worker` is granted SELECT on. */
const EVIDENCE_DISCOVERY_COLUMNS = [
  'id',
  'round_id',
  'session_id',
  'state',
  'next_attempt_at',
  'last_claimed_at',
];
const CAPTURE_TABLES = [
  'rounds',
  'round_participants',
  'round_segments',
  'media_sessions',
  'media_participants',
  'media_worker_leases',
  // The floor guard's one read of web (LAUNCH-7).
  'media_floor_governance',
];
/** The most live sessions one floor guard pass reads; far above any machine's Rounds. */
const MAX_GUARDED_SESSIONS = 1024;
const guardedSession = z.object({
  round_id: z.string(),
  session_id: z.string(),
  room_name: z.string(),
});

/** Each login fact that makes it broader than the worker role, in report order. */
const PRIVILEGE_PROBLEMS = {
  superuser: 'superuser',
  createrole: 'createrole',
  createdb: 'createdb',
  bypassrls: 'bypassrls',
  replication: 'replication',
  outsider: 'not a capture worker',
  writes: 'writes',
  creates: 'creates',
  reads: 'reads',
  others: 'other roles',
} as const;

/**
 * The capture worker's only database reader, run under `daisy_media_worker`.
 * Discovery is advisory: the signed web path claims the lease under the
 * Round and lease locks, and refuses anything this scan saw stale.
 */
export function createMediaWorkerDatabase(input: {
  url: string;
  /** Overrides dialing `url`; tests inject a role-scoped client. */
  client?: SQL;
}) {
  const client =
    input.client ??
    new SQL(input.url, {
      max: 2,
      connectionTimeout: 3,
      idleTimeout: 20,
      connection: RUNTIME_SESSION,
    });
  /**
   * One connection held for the `daisy_work` LISTEN (ADR 0154), outside the
   * two reads use; dialled only when the worker first listens.
   */
  let dedicated: SQL | undefined;
  const listener = () =>
    (dedicated ??=
      input.client ??
      new SQL(input.url, {
        max: 1,
        connectionTimeout: 3,
        connection: RUNTIME_SESSION,
      }));
  return {
    /**
     * Wakes when a Round's media session is created (`media`), and once
     * whenever the LISTEN is (re)established, since wakes sent while it was
     * down are lost. A hint only: discovery still decides (ISSUE-1590).
     */
    listenMediaWakes: (handlers: { readonly onWake: () => void }) =>
      subscribeWorkWakes(listener(), {
        onNotify: (kind) => {
          if (kind === 'media') handlers.onWake();
        },
        onListen: handlers.onWake,
      }),
    async discoverCaptureSessions(
      limit: number,
      excluded: readonly string[] = [],
    ) {
      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 64 ||
        !excluded.every((id) => idSchema.safeParse(id).success)
      )
        throw createAppError('VALIDATION');
      const rows = await query(
        client`
        select s.round_id, s.id as session_id
        from media_sessions s
        join rounds r on r.id = s.round_id
        left join media_worker_leases l on l.session_id = s.id
        where s.ended_at is null and s.unsafe_at is null
          and s.deletion_requested_at is null
          and r.status in ${client([...runningRoundStatuses])}
          and (l.session_id is null or l.expires_at <= clock_timestamp())
          and s.id <> all(string_to_array(${excluded.join(',')}, ','))
        order by s.created_at, s.id
        limit ${limit}`,
        z.object({ round_id: z.string(), session_id: z.string() }),
      );
      return rows.map((row) => ({
        roundId: row.round_id,
        sessionId: row.session_id,
      }));
    },
    /**
     * The floor guard's read (LAUNCH-7.3): the database clock, web's floor
     * governance (null before any web process has renewed it) and every media
     * session not yet ended, a post-round call included, in one statement.
     */
    async readFloorGuard() {
      const [row] = await query(
        client`
        select clock_timestamp() as now,
          (select governed_until from media_floor_governance
            where singleton) as governed_until,
          coalesce((select json_agg(json_build_object(
              'round_id', s.round_id, 'session_id', s.id,
              'room_name', s.room_name))
            from (select round_id, id, room_name from media_sessions
              where ended_at is null
              order by created_at, id
              limit ${MAX_GUARDED_SESSIONS}) s), '[]'::json) as sessions`,
        z.object({
          now: postgresInstantMs,
          governed_until: postgresInstantMs.nullable(),
          sessions: z.array(guardedSession).max(MAX_GUARDED_SESSIONS),
        }),
      );
      if (!row) throw createAppError('INVARIANT');
      return {
        nowMs: row.now,
        governedUntilMs: row.governed_until,
        sessions: row.sessions.map((session) => ({
          roundId: session.round_id,
          sessionId: session.session_id,
          room: session.room_name,
        })),
      };
    },
    /** Startup refuses any login broader than `daisy_media_worker`. */
    async privilegeProblems() {
      const [facts] = await query(
        client`
        select r.rolsuper as superuser, r.rolcreaterole as createrole,
          r.rolcreatedb as createdb, r.rolbypassrls as bypassrls,
          r.rolreplication as replication,
          not pg_has_role(current_user, 'daisy_media_worker', 'usage') as outsider,
          exists (select 1 from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname <> 'information_schema'
              and left(n.nspname, 3) <> 'pg_'
              and ((c.relkind in ('r', 'p', 'v', 'f')
                  and (has_any_column_privilege(c.oid, 'INSERT')
                    or has_any_column_privilege(c.oid, 'UPDATE')
                    or has_table_privilege(c.oid, 'DELETE')
                    or has_table_privilege(c.oid, 'TRUNCATE')))
                or (c.relkind = 'S' and has_sequence_privilege(c.oid, 'UPDATE')))
          ) as writes,
          has_database_privilege(current_database(), 'CREATE')
            or exists (select 1 from pg_namespace n
              where n.nspname <> 'information_schema'
                and left(n.nspname, 3) <> 'pg_'
                and has_schema_privilege(n.oid, 'CREATE')
            ) as creates,
          exists (select 1 from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            where c.relkind in ('r', 'p', 'v', 'm', 'f')
              and n.nspname <> 'information_schema'
              and left(n.nspname, 3) <> 'pg_'
              and not (n.nspname = 'public' and (
                c.relname in ${client(CAPTURE_TABLES)} or (
                  c.relname='necessary_evidence'
                  and not has_table_privilege(c.oid,'SELECT')
                  and not exists(select 1 from pg_attribute a
                    where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
                      and has_column_privilege(c.oid,a.attnum,'SELECT')
                      and a.attname not in ${client(EVIDENCE_DISCOVERY_COLUMNS)})
                )
              ))
              and has_any_column_privilege(c.oid, 'SELECT')
          ) as reads,
          exists (select 1 from pg_roles o
            where o.rolname not in (current_user, 'daisy_media_worker')
              and pg_has_role(current_user, o.oid, 'member')
          ) as others
        from pg_roles r where r.rolname = current_user`,
        z.object({
          superuser: z.boolean(),
          createrole: z.boolean(),
          createdb: z.boolean(),
          bypassrls: z.boolean(),
          replication: z.boolean(),
          outsider: z.boolean(),
          writes: z.boolean(),
          creates: z.boolean(),
          reads: z.boolean(),
          others: z.boolean(),
        }),
      );
      // A missing or unknown fact is a problem: startup fails closed.
      return Object.entries(PRIVILEGE_PROBLEMS).flatMap(([fact, problem]) =>
        facts?.[fact as keyof typeof PRIVILEGE_PROBLEMS] === false
          ? []
          : [problem],
      );
    },
    async close() {
      await client.close();
      if (dedicated && dedicated !== input.client) await dedicated.close();
    },
  };
}
