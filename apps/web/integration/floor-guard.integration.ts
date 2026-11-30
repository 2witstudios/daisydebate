import { requireTestServices } from '@daisy/config';
import { catalogFormats } from '@daisy/db/catalog-formats';
import { createMediaWorkerDatabase } from '@daisy/db/media-worker';
import { scratchDatabase } from '@daisy/db/testing';
import { assertRejects } from '@daisy/errors/testing';
import { createMediaService } from '@daisy/media';
import { createRoomGuard } from '@daisy/media/room-guard';
import {
  FLOOR_GOVERNANCE_LAPSE_MS,
  FLOOR_GUARD_CALL_MS,
  FLOOR_GUARD_READ_MS,
} from '@daisy/protocol/floor-guard';
import type { RoomView } from '@daisy/protocol/room-contract';
import { Room } from '@livekit/rtc-node';
import { createId } from '@paralleldrive/cuid2';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { roundTickProjection } from '../src/features/round-finalization/operations';
import { createFloorGuardBroker } from '../src/features/round-media/floor-guard-credential';
import { createRoundMediaOperations } from '../src/features/round-media/operations';
import { everyoneReady } from './round-judging.test-support';
import {
  localMediaConfig,
  mediaDependencies,
} from './round-media.test-support';
import {
  launchRuntimeRound,
  withRoomRuntime,
} from './round-runtime.test-support';

setupRitewayBun();
const { databaseUrl } = requireTestServices(process.env);

/**
 * LAUNCH-7.6 through real LiveKit and PostgreSQL: web stops renewing its floor
 * governance mid-Round, the floor guard's pieces (its SELECT-only read, web's
 * credential and the room guard) close every open microphone on a token for
 * that room alone, and web's return reopens only what the engine grants. The
 * guard's pass itself (`apps/media-worker/src/floor-guard-run.ts`) is proven
 * on these same seams in its unit tests.
 */
type Fixture = Parameters<Parameters<typeof withRoomRuntime>[0]>[0];
type Caller = Fixture['host'];

const openConversation = catalogFormats.find(
  (format) => format.id === 'open-conversation',
)!;

/** The open conversation for `people`, launched and inside its open segment, where every speaker holds a microphone. */
async function runningConversation(f: Fixture, people: readonly Caller[]) {
  let room: RoomView = (
    await f.create({
      selection: {
        kind: 'custom',
        definition: {
          ...openConversation.definition,
          seats: {
            ...openConversation.definition.seats,
            speakers: people.length,
          },
        },
        config: openConversation.preset,
        competitionType: 'casual',
      },
    })
  ).view;
  for (const [slot, who] of people.entries())
    room = (
      await f.command(who, room, {
        type: 'claim-seat',
        seat: { kind: 'speaker', slot },
      })
    ).view;
  room = await everyoneReady(f, room, people);
  const { roundId } = await launchRuntimeRound(f, room);
  const launched = (await f.store.getRound(roundId))!;
  await f.sql`update rounds set started_at=clock_timestamp()-${launched.rules.countdownMs + 5_000}*interval '1 millisecond' where id=${roundId}`;
  await f.store.executeRoundTick({
    roundId,
    buildProjection: roundTickProjection(createId),
  });
  return roundId;
}

const connect = async (token: string) => {
  const room = new Room();
  await room.connect('ws://127.0.0.1:7880', token, {
    autoSubscribe: false,
    dynacast: false,
  });
  return room;
};

/** Each connected identity's publish grants as LiveKit holds them. */
const publishGrants = async (
  media: ReturnType<typeof createMediaService>,
  roomName: string,
) =>
  Object.fromEntries(
    (await media.publicationPermissions(roomName)).map((entry) => [
      entry.identity,
      [...entry.grants.publish].sort(),
    ]),
  );

test('a web outage closes every open microphone through the floor guard, and web’s return reopens only the engine’s grants (LAUNCH-7.6)', async () => {
  const scratch = scratchDatabase(databaseUrl, 'floorguard');
  await scratch.create();
  try {
    await scratch.migrate(() => true);
    await withRoomRuntime(
      async (f) => {
        const roundId = await runningConversation(f, [f.host, f.guest]);
        // Whether web's own last renewal still governs (ADR 0943).
        let governing = true;
        const deps = { ...mediaDependencies(f), governs: () => governing };
        const media = createRoundMediaOperations(deps);
        const vendor = createMediaService({ config: localMediaConfig });
        const connected: Room[] = [];
        let roomName = '';
        const other = createId();
        try {
          for (const who of [f.host, f.guest])
            connected.push(
              await connect((await media.session(roundId, who.actorId)).token),
            );
          await media.reconcile(roundId);
          const [session] = await f.sql<
            { id: string; room_name: string }[]
          >`select id, room_name from media_sessions where round_id=${roundId}`;
          roomName = session!.room_name;
          const before = await publishGrants(vendor, roomName);
          assert({
            given: 'two speakers inside the open segment',
            should:
              'each hold an open microphone, so closing it is a real proof',
            actual: Object.values(before).map((grants) =>
              grants.includes('microphone'),
            ),
            expected: [true, true],
          });

          const resumed: string[] = [];
          const broker = createFloorGuardBroker({
            rooms: f.store.floorGovernance,
            media: {
              guardToken: vendor.guardToken,
              apiUrls: [localMediaConfig.url],
            },
            deadline: (work) => work,
            governedForMs: () => (governing ? FLOOR_GOVERNANCE_LAPSE_MS : 0),
            resumeFloor: (id) => void resumed.push(id),
          });
          const worker = createMediaWorkerDatabase({
            url: scratch.url,
            client: f.sql,
          });
          const lapsed = async () => {
            const read = await worker.readFloorGuard();
            return (
              read.governedUntilMs === null ||
              read.governedUntilMs <= read.nowMs
            );
          };
          const closedMicrophones = await (async () => {
            await f.store.floorGovernance.renewFloorGovernance(
              FLOOR_GOVERNANCE_LAPSE_MS,
            );
            const governed = !(await lapsed());
            // While web governs, the guard only holds its credential.
            const credential = await broker.credential(roundId, {
              sessionId: session!.id,
              closed: false,
            });
            const untouched = await publishGrants(vendor, roomName);
            // Web stops renewing: by the database clock its governance runs out.
            await f.sql`update media_floor_governance set governed_until=clock_timestamp()-interval '1 millisecond'`;
            governing = false;
            const startedMs = performance.now();
            const lapse = await lapsed();
            const read = await worker.readFloorGuard();
            const closed = await createRoomGuard({
              ...credential,
              callMs: FLOOR_GUARD_CALL_MS,
            }).closePublishing();
            const passMs = performance.now() - startedMs;
            return {
              governed,
              untouched,
              lapse,
              guarded: read.sessions.map((entry) => entry.room),
              closed,
              passMs,
              credential,
            };
          })();
          assert({
            given:
              'web’s governance lapsed by the database clock with both microphones open',
            should:
              'be read as lapsed under the worker’s read, and close both speakers’ publishing (microphone and camera) in one pass inside its read and two LiveKit calls',
            actual: {
              governed: closedMicrophones.governed,
              untouched: closedMicrophones.untouched,
              lapse: closedMicrophones.lapse,
              guarded: closedMicrophones.guarded,
              closed: closedMicrophones.closed,
              inBound:
                closedMicrophones.passMs <=
                FLOOR_GUARD_READ_MS + 2 * FLOOR_GUARD_CALL_MS,
              grants: await publishGrants(vendor, roomName),
              told: resumed,
            },
            expected: {
              governed: true,
              untouched: before,
              lapse: true,
              guarded: [roomName],
              closed: 2,
              inBound: true,
              grants: Object.fromEntries(
                Object.entries(before).map(([identity]) => [
                  identity,
                  [] as string[],
                ]),
              ),
              told: [],
            },
          });

          await vendor.createRoom(other);
          await assertRejects({
            given: 'the guard’s credential turned on another room',
            should: 'be refused by LiveKit: it administers its own room alone',
            actual: () =>
              createRoomGuard({
                room: other,
                urls: closedMicrophones.credential.urls,
                token: closedMicrophones.credential.token,
                callMs: FLOOR_GUARD_CALL_MS,
              }).closePublishing(),
            code: 'AUTHORIZATION',
          });

          // A web pass while web itself does not govern opens nothing back.
          await media.reconcile(roundId);
          assert({
            given: 'a web pass while web’s own governance has lapsed',
            should: 'reopen nothing the guard closed',
            actual: await publishGrants(vendor, roomName),
            expected: Object.fromEntries(
              Object.keys(before).map((identity) => [identity, [] as string[]]),
            ),
          });

          // Web governs again, and the guard tells it of the close.
          governing = true;
          await f.store.floorGovernance.renewFloorGovernance(
            FLOOR_GOVERNANCE_LAPSE_MS,
          );
          await broker.credential(roundId, {
            sessionId: session!.id,
            closed: true,
          });
          assert({
            given: 'web governing again and told of the close',
            should: 'ask for that Round’s floor, and reopen nothing by itself',
            actual: {
              lapse: await lapsed(),
              told: resumed,
              grants: await publishGrants(vendor, roomName),
            },
            expected: {
              lapse: false,
              told: [roundId],
              grants: Object.fromEntries(
                Object.entries(before).map(([identity]) => [
                  identity,
                  [] as string[],
                ]),
              ),
            },
          });
          await media.reconcile(roundId);
          assert({
            given: 'web’s pass after the guard told it of the close',
            should:
              'reopen exactly what the engine grants and nothing the guard took',
            actual: await publishGrants(vendor, roomName),
            expected: before,
          });
        } finally {
          for (const room of connected) await room.disconnect();
          if (roomName && (await vendor.exists(roomName)))
            await vendor.deleteRoom(roomName);
          if (await vendor.exists(other)) await vendor.deleteRoom(other);
        }
      },
      { databaseUrl: scratch.url },
    );
  } finally {
    await scratch.drop();
  }
}, 90_000);
