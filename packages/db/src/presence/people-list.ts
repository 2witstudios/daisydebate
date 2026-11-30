import { storedFriendshipStates } from '@daisy/protocol/friends';
import { actorKinds } from '../schema/actors';
import { listedWord } from '../lifecycle-sql';
import type { AgeBand, RatingDivision } from '@daisy/protocol/ladder';
import type { CompetitionType } from '@daisy/protocol/round';
import { ageBands, divisionOfAgeBand } from '@daisy/protocol/ladder';
import { challengeModes } from '@daisy/protocol/lobby/eligibility';
import { readChallengeDebaters } from '../challenges/lobby';
import { readOfficialStandingLobbies } from '../official-standing-lobbies';
import { divisionAgeBand } from '../ladder-division-band';
import { sql, type SQL } from 'drizzle-orm';
import { idSchema } from '@daisy/protocol/primitives';
import {
  type ChosenStatus,
  type MemberPlacement,
} from '@daisy/protocol/presence-setting';
import { type PeopleFilter } from '@daisy/protocol/people-list';
import {
  readOwnCollection,
  requireOwnScope,
  type OwnCollectionFence,
} from '../authorization';
import { placementOf, readAvailability } from './availability';
import { instrumented, type DatabaseEventSink } from '../instrumented';
import { admittedParticipant } from '../participant-admission';
import type { Tx, TxSource } from '../tx';
import { query as queryRows } from '../raw-rows';
import { z } from 'zod';

type PeopleListScope = { readonly userId: string; readonly actorId: string };

export type PersonRow = {
  readonly actorId: string;
  readonly username: string;
  readonly chosen: ChosenStatus;
  readonly placement: MemberPlacement;
  readonly friend: boolean;
  readonly online: boolean;
  readonly requesterActorId: string | null;
  readonly friendshipState: 'pending' | 'accepted' | null;
  /**
   * The ladder division this member debates on (ADR 0147), from their age
   * record, so a card names it even before they are rated; never an age.
   */
  readonly division: RatingDivision | null;
  readonly challengeModes: readonly CompetitionType[];
};

export type PeopleListCursor = {
  readonly friend: boolean;
  readonly online: boolean;
  readonly username: string;
  readonly actorId: string;
};

export type PeopleListPageInput = {
  /**
   * Live leases, read from Redis by the caller. They say who counts as online,
   * never who is listed, and presence grants nothing.
   */
  readonly onlineActorIds: readonly string[];
  /** The bands the one admission rule admits, from `@daisy/auth`. */
  readonly admittedAgeBands: readonly AgeBand[];
  readonly now: string;
  /**
   * Every listed member, the reader and any blocked pair included
   * (`countListedMembers`): one shared read the caller keeps for a while, so
   * a poll never counts the whole membership (ISSUE-1595).
   */
  readonly listedMembers: number;
  readonly filter: PeopleFilter;
  readonly query: string | null;
  readonly after: PeopleListCursor | null;
  readonly limit: number;
};

export type PeopleListPage = {
  readonly rows: readonly PersonRow[];
  readonly counts: {
    readonly everyone: number;
    readonly friends: number;
    readonly online: number;
  };
  readonly self: {
    readonly chosen: ChosenStatus;
    readonly placement: MemberPlacement;
  };
};

/** The most leases one read considers; the caller's Redis scan stops here. */
export const ONLINE_LEASES_MAX = 10_000;

/** One bound value however many ids: every id was validated above. */
const textArray = (values: readonly string[]) =>
  sql`string_to_array(${values.join(',')}, ',')`;

/**
 * Who is listed to anyone (ADR 0105): every named, current, admitted human.
 * A reader's list is this, less the reader and any blocked pair.
 */
const listedFrom = (at: Date, admittedAgeBands: readonly AgeBand[]) => sql`
  from actors a
  join users u on u.id = a.user_id and u.deleted_at is null
    and u.username is not null and u.email_verified
  where a.kind = ${listedWord(actorKinds, 'human')}
    and ${admittedParticipant(sql`u.id`, at, admittedAgeBands)}`;

/**
 * Who this reader may see (ADR 0105): every listed member other than the
 * reader, with no block either way. The block filter is why this is an HTTP
 * read rather than a shared observed body.
 */
const visibleFrom = (
  viewerId: string,
  at: Date,
  admittedAgeBands: readonly AgeBand[],
) => sql`
  from actors a
  join users u on u.id = a.user_id and u.deleted_at is null
    and u.username is not null and u.email_verified
  left join presence_settings ps on ps.actor_id = a.id
  left join contact_pairs p on p.low_actor_id = least(a.id, ${viewerId})
    and p.high_actor_id = greatest(a.id, ${viewerId})
  left join friendships f on f.low_actor_id = least(a.id, ${viewerId})
    and f.high_actor_id = greatest(a.id, ${viewerId})
  where a.kind = ${listedWord(actorKinds, 'human')} and a.id <> ${viewerId}
    and ${admittedParticipant(sql`u.id`, at, admittedAgeBands)}
    and not coalesce(p.low_blocks_high or p.high_blocks_low, false)`;

const isFriend = sql`coalesce(f.state = ${listedWord(storedFriendshipStates, 'accepted')}, false)`;

/** The reader's friends, found from the reader's own pairs, never by a scan. */
const amongFriends = (viewerId: string) => sql`a.id in (
  select case when fr.low_actor_id = ${viewerId} then fr.high_actor_id else fr.low_actor_id end
  from friendships fr
  where (fr.low_actor_id = ${viewerId} or fr.high_actor_id = ${viewerId})
    and fr.state = ${listedWord(storedFriendshipStates, 'accepted')})`;

/** Appearing offline reads exactly as holding no lease, so nothing tells which. */
const isOnline = (ids: readonly string[]) =>
  sql`(a.id = any(${textArray(ids)}) and coalesce(ps.chosen_status, 'online') <> 'appearing_offline')`;

/** Where a row sorts: friends first (0), then online (0), then by name. */
type Section = { readonly friend: boolean; readonly online: boolean };
const rankOf = ({ friend, online }: Section) =>
  (friend ? 0 : 2) + (online ? 0 : 1);

/**
 * The keyset condition for one section whose rows share a rank: the whole
 * section when the cursor sorts before it, the names after the cursor's when
 * it sits in it, and nothing once the cursor has passed it. Names are unique
 * however written (`users_username_lower_unique`), so the name alone places
 * the cursor.
 */
const afterIn = (section: Section, after: PeopleListCursor | null) => {
  if (after === null) return sql``;
  const here = rankOf(section);
  const cursor = rankOf(after);
  if (cursor < here) return sql``;
  if (cursor > here) return sql`and false`;
  return sql`and lower(u.username) > ${after.username.toLowerCase()}`;
};

const personRow = z.object({
  actorId: z.string(),
  userId: z.string(),
  username: z.string(),
  chosen: z.enum(['online', 'busy', 'appearing_offline']),
  friend: z.boolean(),
  online: z.boolean(),
  requesterActorId: z.string().nullable(),
  friendshipState: z.enum(['pending', 'accepted']).nullable(),
});
type ListedPerson = z.output<typeof personRow>;

/** One listed person as this reader sees them. */
const personColumns = (
  online: SQL,
) => sql`a.id as "actorId", u.id as "userId", u.username,
  coalesce(ps.chosen_status, 'online') as chosen,
  ${isFriend} as friend,
  ${online} as online,
  f.requester_actor_id as "requesterActorId",
  f.state as "friendshipState"`;

const nameContains = (query: string | null) =>
  query
    ? sql`and position(${query.toLowerCase()} in lower(u.username)) > 0`
    : sql``;

/**
 * The friends and the online members on the page, in order: both sections
 * are found from the reader's own pairs and the live leases, never by a
 * scan, so their cost follows the reader's friends and who is online.
 */
function knownSections(
  viewerId: string,
  input: Omit<PeopleListPageInput, 'listedMembers'>,
): SQL {
  const from = visibleFrom(
    viewerId,
    new Date(input.now),
    input.admittedAgeBands,
  );
  const online = isOnline(input.onlineActorIds);
  const named = nameContains(input.query);
  // Friends sort online first within their section; there are few of them.
  const friendsAfter = input.after
    ? sql`and (case when ${online} then 0 else 1 end, lower(u.username), a.id) > (${input.after.friend ? (input.after.online ? 0 : 1) : 2}, ${input.after.username.toLowerCase()}, ${input.after.actorId})`
    : sql``;
  const sections = [
    sql`(select ${personColumns(online)} ${from} and ${amongFriends(viewerId)} ${named} ${friendsAfter}
      order by case when ${online} then 0 else 1 end, lower(u.username), a.id
      limit ${input.limit})`,
    ...(input.filter === 'friends'
      ? []
      : [
          sql`(select ${personColumns(online)} ${from} and not ${isFriend} and ${online} ${named}
            ${afterIn({ friend: false, online: true }, input.after)}
            order by lower(u.username) limit ${input.limit})`,
        ]),
  ];
  return sql`select * from (${sql.join(sections, sql` union all `)}) listed
    order by case when friend then 0 else 2 end + case when online then 0 else 1 end,
      lower(username), "actorId"
    limit ${input.limit}`;
}

/** How many names the rest of the list reads at a time. */
const REST_BATCH = 100;

/**
 * The next names in order after `after` (a lowercased name, or null for the
 * first): `users` alone, walked through `users_username_lower_unique`, so a
 * batch costs the same whatever the number of members (ISSUE-1595; an
 * integration test reads its plan).
 */
export const listedNamesAfter = (
  after: string | null,
  query: string | null,
  batch: number,
): SQL => sql`select u.id, lower(u.username) as name from users u
  where u.deleted_at is null and u.username is not null and u.email_verified
    ${after === null ? sql`` : sql`and lower(u.username) > ${after}`}
    ${nameContains(query)}
  order by lower(u.username) limit ${batch}`;

/**
 * The rest of the list, offline and not friends, by name: names are read in
 * batches from the name index and only those batches are checked against the
 * reader's view, until the page is full or the names run out. Its work
 * follows the page and the names skipped on the way (friends, online,
 * blocked or not admitted), never the whole membership.
 */
async function readRestOfList(
  tx: Tx,
  viewerId: string,
  input: Omit<PeopleListPageInput, 'listedMembers'>,
  wanted: number,
): Promise<readonly ListedPerson[]> {
  const rest = { friend: false, online: false } as const;
  let after =
    input.after !== null && rankOf(input.after) === rankOf(rest)
      ? input.after.username.toLowerCase()
      : null;
  const from = visibleFrom(
    viewerId,
    new Date(input.now),
    input.admittedAgeBands,
  );
  const online = isOnline(input.onlineActorIds);
  const found: ListedPerson[] = [];
  for (;;) {
    const names = await queryRows(
      tx,
      z.object({ id: z.string(), name: z.string() }),
      listedNamesAfter(after, input.query, REST_BATCH),
    );
    if (names.length > 0)
      found.push(
        ...(await queryRows(
          tx,
          personRow,
          sql`select ${personColumns(online)} ${from}
            and u.id = any(${textArray(names.map((name) => name.id))})
            and not ${isFriend} and not ${online}
            order by lower(u.username)`,
        )),
      );
    const last = names.at(-1);
    if (found.length >= wanted || names.length < REST_BATCH || !last)
      return found.slice(0, wanted);
    after = last.name;
  }
}

/**
 * One keyset page, friends first, then online, then by name, and the list's
 * totals (ADR 0105). Its cost follows the page, the reader's friends and
 * blocks, and who is online, never how many members there are (ISSUE-1595):
 * each section is read in its own order up to the page's size (the rest by
 * the unique `lower(username)` index), and the whole list is counted from
 * the shared `listedMembers` less the reader and the reader's blocks.
 */
export function readPeopleListPage(
  database: TxSource,
  scope: PeopleListScope,
  input: PeopleListPageInput,
  authorize: OwnCollectionFence<PeopleListScope>,
): Promise<PeopleListPage> {
  requireOwnScope(scope);
  for (const id of input.onlineActorIds) idSchema.parse(id);
  return readOwnCollection(database, scope, authorize, async (tx) => {
    const self = await readAvailability(tx, scope.actorId);
    const at = new Date(input.now);
    const from = visibleFrom(scope.actorId, at, input.admittedAgeBands);
    const online = isOnline(input.onlineActorIds);
    const friends = amongFriends(scope.actorId);
    const [counts] = await queryRows(
      tx,
      z.object({
        friends: z.number(),
        online: z.number(),
        unlisted: z.number(),
      }),
      sql`select
        (select count(*)::int ${from} and ${friends}) as friends,
        (select count(*)::int ${from} and ${online}) as online,
        -- The reader and the members of the reader's blocked pairs, as far
        -- as the shared total counted them.
        (select count(*)::int ${listedFrom(at, input.admittedAgeBands)}
          and (a.id = ${scope.actorId} or a.id in (
            select case when p.low_actor_id = ${scope.actorId} then p.high_actor_id else p.low_actor_id end
            from contact_pairs p
            where (p.low_actor_id = ${scope.actorId} or p.high_actor_id = ${scope.actorId})
              and (p.low_blocks_high or p.high_blocks_low)))) as unlisted`,
    );
    // Sections in rank order, each in its own order: the page is the known
    // sections, then the rest of the list read on from the name index.
    const known = await queryRows(
      tx,
      personRow,
      knownSections(scope.actorId, input),
    );
    const ranked =
      input.filter === 'friends' || known.length >= input.limit
        ? known
        : [
            ...known,
            ...(await readRestOfList(
              tx,
              scope.actorId,
              input,
              input.limit - known.length,
            )),
          ];
    const details = await queryRows(
      tx,
      z.object({
        actorId: z.string(),
        placement: z.enum(['round', 'room']).nullable(),
        ageBand: z.enum(ageBands).nullable(),
      }),
      sql`select a.id as "actorId", ${placementOf(sql`a.id`)} as placement,
        (select ${divisionAgeBand()} from account_age where account_age.user_id = a.user_id) as "ageBand"
      from actors a where a.id = any(${textArray(ranked.map((row) => row.actorId))})`,
    );
    const detailOf = new Map(details.map((row) => [row.actorId, row]));
    const lobbies = await readOfficialStandingLobbies(tx);
    const debaters = await readChallengeDebaters(
      tx,
      [scope.userId, ...ranked.map(({ userId }) => userId)],
      lobbies,
    );
    const own = debaters.get(scope.userId);
    const people = ranked.map(({ userId, ...row }) => {
      const detail = detailOf.get(row.actorId);
      return {
        ...row,
        placement: detail?.placement ?? null,
        division: divisionOfAgeBand(detail?.ageBand ?? null),
        challengeModes: challengeModes(lobbies, own, debaters.get(userId)),
      };
    });
    return {
      rows: people,
      counts: {
        everyone: Math.max(0, input.listedMembers - (counts?.unlisted ?? 0)),
        friends: counts?.friends ?? 0,
        online: counts?.online ?? 0,
      },
      self,
    };
  });
}

/**
 * Every listed member, read by no reader in particular (ADR 0105): the one
 * read whose cost follows the membership, so callers share it across readers
 * and keep it for a while (ISSUE-1595).
 */
export async function countListedMembers(
  database: TxSource,
  input: {
    readonly now: string;
    readonly admittedAgeBands: readonly AgeBand[];
  },
): Promise<number> {
  const [row] = await queryRows(
    database,
    z.object({ listed: z.number() }),
    sql`select count(*)::int as listed ${listedFrom(new Date(input.now), input.admittedAgeBands)}`,
  );
  return row?.listed ?? 0;
}

/** The people list's read (ADR 0105), instrumented. */
export const peopleListOperations = ({
  database,
  eventSink,
}: {
  readonly database: TxSource;
  readonly eventSink?: DatabaseEventSink | undefined;
}) => ({
  readPeopleListPage: (
    scope: PeopleListScope,
    input: PeopleListPageInput,
    authorize: OwnCollectionFence<PeopleListScope>,
  ) =>
    instrumented(eventSink, 'readPeopleListPage', () =>
      readPeopleListPage(database, scope, input, authorize),
    ),
  countListedMembers: (input: Parameters<typeof countListedMembers>[1]) =>
    instrumented(eventSink, 'countListedMembers', () =>
      countListedMembers(database, input),
    ),
});
