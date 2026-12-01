import { openWebDatabase } from '../src/server/database';
import { hostWaits } from '@daisy/worker/host';
import { decisionRelease as roundDecisionReleasePolicy } from '../src/features/notifications/decision-release';
import { pinRankedFixturePool } from '@daisy/db/testing';
import { SQL } from 'bun';
import { admitParticipants } from '@daisy/db/testing';
import { createId } from '@paralleldrive/cuid2';
import { systemId } from '@daisy/clock';
import { requireTestServices } from '@daisy/config';
import { youthRoundLinkedAdults } from '@daisy/db/youth-live';
import { createRedis, redisKey } from '@daisy/redis';
import { createBoundedTestClient, testNamespace } from '@daisy/redis/testing';
import { deleteNamespace } from '@daisy/redis/namespaces';
import { affirmativeSide, negativeSide, sideSeat } from '@daisy/protocol/seats';
import { isNamedSeat } from '@daisy/protocol/round-view';
import {
  type RoomCommand,
  type RoomCreate,
  type RoomView,
} from '@daisy/protocol/room-contract';
import { roundViewReader } from '../src/features/round-runtime/reads';
import { createRoomRuntimeOperations } from '../src/features/room-runtime/operations';
import { foundationSelection } from './foundation-selection.test-support';
import { aiAdmissionOptions } from '../src/features/round-runtime/worker-policy';
import {
  admitAllowance,
  allowanceCeilings,
  canUseAiAllowance,
} from '@daisy/auth/authorization';

import { drawEntropy } from '../src/features/room-runtime/entropy';
import { createRequestFlagReader } from '../src/features/flags/reader';
import { releaseAdmission } from '../src/features/flags/admission';
import { grantReleaseOverride } from '../src/features/operator-api/flag-override.test-support';
import { deleteOrphanNotificationSignals } from './notification-signals.test-support';
const services = requireTestServices(process.env);
/**
 * A free account whose trial is spent (DEC-515): the production allowance with
 * no free use left, so a host without Premium meets the refusal.
 */
export const trialSpent = {
  aiAllowance: {
    accountEligible: canUseAiAllowance,
    decide: (
      ...[account, facts, request, now]: Parameters<
        NonNullable<
          NonNullable<Parameters<typeof withRoomRuntime>[1]>['aiAllowance']
        >['decide']
      >
    ) =>
      admitAllowance(account, facts, request, {
        now,
        betaGrantsPremium: true,
        ceilings: {
          ...allowanceCeilings,
          freeTrial: { ai_round: 0, casual_ai_judge: 0, round_analysis: 0 },
        },
      }),
  },
};

export async function withRoomRuntime(
  run: (context: Awaited<ReturnType<typeof fixture>>) => Promise<void>,
  options: Pick<
    Parameters<typeof openWebDatabase>[0],
    | 'client'
    | 'profile'
    | 'botAdmission'
    | 'aiAllowance'
    | 'judging'
    | 'botPublication'
    | 'roundAnalysis'
    | 'roundTime'
    | 'decisionRelease'
  > & {
    /** A private scratch database whose owner drops the entire aggregate. */ readonly databaseUrl?: string;
  } = {},
) {
  const f = await fixture(options);
  try {
    await run(f);
  } finally {
    await f.close();
  }
}
async function fixture(
  options: Pick<
    Parameters<typeof openWebDatabase>[0],
    | 'client'
    | 'profile'
    | 'botAdmission'
    | 'aiAllowance'
    | 'judging'
    | 'botPublication'
    | 'roundAnalysis'
    | 'roundTime'
    | 'decisionRelease'
  > & { readonly databaseUrl?: string },
) {
  const { databaseUrl = services.databaseUrl, ...storeOptions } = options;
  const sql = new SQL(databaseUrl),
    client = createBoundedTestClient(services.redisUrl),
    namespace = testNamespace(createId());
  // Refusal-only cases may never issue an adapter command; cleanup still scans its namespace.
  await client.connect();
  const redis = createRedis({
    url: services.redisUrl,
    namespace,
    client,
    waits: hostWaits,
  });
  const store = openWebDatabase({
    waits: hostWaits,
    decisionRelease: roundDecisionReleasePolicy,
    url: databaseUrl,
    nextActorId: createId,
    ...aiAdmissionOptions({
      PREMIUM_BETA_GRANT: true,
    }),
    ...storeOptions,
  });
  const flagCommands: string[] = [];
  /** Turns bot debates on or off for one account through the operator command. */
  const setBotDebates = async (userId: string, enabled: boolean) => {
    flagCommands.push(
      await grantReleaseOverride({
        store,
        key: 'bot-debates',
        userId,
        nextId: createId,
        enabled,
      }),
    );
  };
  const callers: { userId: string; actorId: string }[] = [],
    rooms: string[] = [],
    bots: string[] = [];
  /** A bot debater: it may hold only a side seat. */
  const bot = async () => {
    const actorId = createId();
    await sql`insert into actors(id,kind) values (${actorId},'bot')`;
    bots.push(actorId);
    await sql`insert into bot_profiles(actor_id,name,persona,voice) values (${actorId},'Fixture bot','Argue only from the motion','test')`;
    return { actorId };
  };
  /** An AI judge: it may hold only the judge seat (ISSUE-750). */
  const aiJudge = async () => {
    const actorId = createId();
    await sql`insert into actors(id,kind) values (${actorId},'bot')`;
    bots.push(actorId);
    await sql`insert into ai_judge_profiles(actor_id,name) values (${actorId},'Fixture judge')`;
    return { actorId };
  };
  /**
   * A Room caller, an admitted participant (ADR 0075); removing the user
   * cascades. Bot debates are opened for them as an operator opens them for
   * a real account (ADR 0921) unless the case is about an ordinary member.
   */
  const caller = async (options: { readonly botDebates?: boolean } = {}) => {
    const userId = createId(),
      actorId = createId();
    await sql`insert into users (id,username,email_verified) values (${userId},${`u-${userId}`},true)`;
    await sql`insert into actors (id,kind,user_id) values (${actorId},'human',${userId})`;
    await admitParticipants(sql, [userId]);
    if (options.botDebates !== false) await setBotDebates(userId, true);
    const c = { userId, actorId };
    callers.push(c);
    return c;
  };
  const host = await caller(),
    guest = await caller(),
    outsider = await caller();
  let failAfterReady = false;
  let unavailable = false;
  let consentReads = 0;
  let gate: (() => Promise<void>) | null = null;
  let readyGate: (() => Promise<void>) | null = null;
  const controlled = {
    ...redis,
    setRoomConsent: async (
      ...args: Parameters<typeof redis.setRoomConsent>
    ) => {
      if (readyGate) await readyGate();
      await redis.setRoomConsent(...args);
      if (failAfterReady) throw new Error('fixture crash after consent write');
    },
    readRoomConsent: async (
      ...args: Parameters<typeof redis.readRoomConsent>
    ) => {
      consentReads += 1;
      if (unavailable) throw new Error('fixture Redis unavailable');
      if (gate) await gate();
      return redis.readRoomConsent(...args);
    },
  };
  // Uncached: each read sees the links as they stand (ADR 0155).
  const linkedAdults = youthRoundLinkedAdults({
    readRoundYouth: store.readRoundYouth,
    people: store.readYouthRoundPeople,
  });
  /** The display reader each request builds, against the real flag rows. */
  const botDebatesReleased = (userId: string) =>
    createRequestFlagReader({
      read: store.readFlagSnapshot,
      now: Date.now,
      diagnostic: () => {},
      releaseDefault: false,
    })('bot-debates', userId);
  const operations = createRoomRuntimeOperations({
    linkedAdults,
    store,
    redis: controlled,
    ids: systemId,
    entropy: drawEntropy,
    consentTtlMs: () => 60_000,
    aiSeats: () => ({ debater: true, judge: true }),
    botDebatesReleased,
    botRelease: releaseAdmission('bot-debates', false),
    botInterjectionRelease: releaseAdmission('bot-interjections', false),
    betaGrantsPremium: true,
  });
  const operationsWithBotAvailability = (available: boolean) =>
    createRoomRuntimeOperations({
      linkedAdults,
      store,
      redis: controlled,
      ids: systemId,
      entropy: drawEntropy,
      consentTtlMs: () => 60_000,
      aiSeats: () => ({ debater: available, judge: available }),
      botDebatesReleased,
      botRelease: releaseAdmission('bot-debates', false),
      botInterjectionRelease: releaseAdmission('bot-interjections', false),
      betaGrantsPremium: true,
    });
  /** The proof format every Room suite builds on; off the picker (FMT-1), so custom. */
  const foundation = async () => ({
    definition: foundationSelection.definition,
    preset: { config: foundationSelection.config },
  });
  const create = async (
    overrides: Partial<RoomCreate> = {},
    who: typeof host = host,
  ) => {
    const selection = overrides.selection ?? foundationSelection;
    const r = await operations.create(who, {
      commandId: createId(),
      title: 'Durable room',
      resolution:
        selection.kind !== 'custom' && selection.formatId === 'freestyle'
          ? { kind: 'strike' }
          : { kind: 'custom', text: 'Cities should make transit free' },
      visibility: 'public',
      selection: foundationSelection,
      // Round proofs play known sides; the coin flip has its own proofs (ADR 0145).
      sides: 'fixed',
      ...overrides,
    });
    rooms.push(r.view.id);
    return r;
  };
  const command = (
    who: typeof host,
    view: RoomView,
    body: unknown,
    commandId = createId(),
  ) =>
    operations.command(who, view.id, {
      ...(body as object),
      commandId,
      expectedVersion: view.version,
    } as RoomCommand);
  const snapshot = async (id: string) => {
    const [r] =
      await sql`select (select row_to_json(r) from rooms r where id=${id}) room,
      (select coalesce(json_agg(p order by id),'[]'::json) from room_participants p where room_id=${id}) seats,
      (select coalesce(json_agg(c order by command_id),'[]'::json) from room_commands c where room_id=${id}) commands,
      (select coalesce(json_agg(r order by id),'[]'::json) from rounds r where room_id=${id}) rounds,
      (select coalesce(json_agg(o order by seq),'[]'::json) from outbox o where topic=${`room:${id}`}) outbox`;
    return JSON.stringify(r);
  };
  const consent = (
    who: typeof host,
    view: RoomView,
    type: 'ready' | 'unready',
  ) =>
    command(who, view, {
      type,
      expectedConsentVersion: view.participants
        .filter(isNamedSeat)
        .find((p) => p.actorId === who.actorId)!.consentVersion,
      ...(type === 'ready' && view.captureNotice
        ? { noticeVersion: view.captureNotice.version }
        : {}),
    });
  const seatBotOpponent = async (view: RoomView, actorId: string) => {
    view = (
      await command(host, view, {
        type: 'claim-seat',
        seat: sideSeat(affirmativeSide),
      })
    ).view;
    view = (
      await command(host, view, {
        type: 'assign-seat',
        actorId,
        seat: sideSeat(negativeSide),
      })
    ).view;
    return (await consent(host, await operations.view(host, view.id), 'ready'))
      .view;
  };
  /** A new host and guest: one user holds one active Room (ADR 0070). */
  const freshCast = async () => ({
    host: await caller(),
    guest: await caller(),
  });
  const callerOf = (actorId: string) => {
    const found = callers.find((c) => c.actorId === actorId);
    if (!found) throw new Error('No fixture caller holds that actor');
    return found;
  };
  const assemble = async (
    overrides: Partial<RoomCreate> = {},
    cast: { readonly host: typeof host; readonly guest: typeof host } = {
      host,
      guest,
    },
    ready = true,
  ) => {
    let view = (await create(overrides, cast.host)).view;
    view = (
      await command(cast.host, view, {
        type: 'claim-seat',
        seat: sideSeat(affirmativeSide),
      })
    ).view;
    view = (
      await command(cast.guest, view, {
        type: 'claim-seat',
        seat: sideSeat(negativeSide),
      })
    ).view;
    if (ready)
      for (const c of [cast.host, cast.guest])
        view = (await consent(c, view, 'ready')).view;
    return operations.view(cast.host, view.id);
  };
  const afterRooms: (() => Promise<void>)[] = [];
  return {
    sql,
    store,
    markRanked: async (roundId: string) => {
      const archive = await pinRankedFixturePool(sql, roundId);
      if (archive)
        afterRooms.push(async () => {
          await sql`delete from seasons where id=${archive}`;
        });
    },
    afterRooms: (cleanup: () => Promise<void>) => {
      afterRooms.push(cleanup);
    },
    redis,
    operations,
    roundView: roundViewReader(store, linkedAdults),
    linkedAdults,
    operationsWithBotAvailability,
    host,
    guest,
    outsider,
    /** Another member, cleaned up with the rest. */
    member: caller,
    setBotDebates,
    bot,
    aiJudge,
    create,
    foundation,
    foundationSelection,
    command,
    consent,
    seatBotOpponent,
    snapshot,
    assemble,
    freshCast,
    callerOf,
    failAfterReady: (value: boolean) => {
      failAfterReady = value;
    },
    unavailable: (value: boolean) => {
      unavailable = value;
    },
    consentReads: () => consentReads,
    gateReady: (next: typeof readyGate) => {
      readyGate = next;
    },
    gateConsent: (next: typeof gate) => {
      gate = next;
    },
    expire: async (view: RoomView, actorId: string) => {
      const [fence] = await sql<
        { readiness_command_id: string }[]
      >`select readiness_command_id from room_participants where room_id=${view.id} and actor_id=${actorId}`;
      if (!fence?.readiness_command_id)
        throw new Error('Expiry proof requires committed consent');
      return client.send('PEXPIREAT', [
        redisKey(
          namespace,
          'room-ready',
          view.id,
          String(view.version),
          actorId,
          fence.readiness_command_id,
        ),
        '1',
      ]);
    },
    close: async () => {
      await store.close();
      await deleteNamespace(client, namespace);
      redis.close();
      try {
        // Append-only fixture records in a private database live until its owning test drops it.
        if (databaseUrl !== services.databaseUrl) return;
        for (const id of rooms) {
          await sql`delete from outbox where topic=${`room:${id}`}`;
          await sql`delete from outbox where topic in (select 'round:' || id from rounds where room_id=${id})`;
          await sql`delete from rounds where room_id=${id}`;
          await deleteOrphanNotificationSignals(sql);
          await sql`delete from rooms where id=${id}`;
          await deleteOrphanNotificationSignals(sql);
        }
        for (const cleanup of afterRooms) await cleanup();
        for (const actorId of bots)
          await sql`delete from actors where id=${actorId}`;
        for (const c of callers) {
          const formats =
            await sql`select id from formats where created_by_actor_id=${c.actorId}`;
          for (const f of formats) {
            await sql`delete from formats where id=${f.id}`;
            await sql`delete from format_revisions where format_id=${f.id}`;
          }
          await sql`delete from actors where id=${c.actorId}`;
          await sql`delete from users where id=${c.userId}`;
        }
        // Overrides went with their users. The receipts and change events
        // the operator commands wrote go by command id: an erased account's
        // flag receipts outlive the account (daisy_erase_flag_subject). The
        // flag row goes once no suite holds one.
        if (flagCommands.length > 0) {
          await sql`delete from operator_command_receipts where command_id in ${sql(flagCommands)}`;
          await sql`delete from flag_change_events where command_id in ${sql(flagCommands)}`;
        }
        await sql`delete from release_flags where key = 'bot-debates'
          and not exists (select 1 from flag_account_overrides where key = 'bot-debates')
          and not exists (select 1 from flag_change_events where key = 'bot-debates')`;
      } finally {
        await sql.close();
      }
    },
  };
}
