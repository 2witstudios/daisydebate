import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { assertRejects } from '@daisy/errors/testing';
import {
  ParticipantInfo,
  ServerError,
  TokenVerifier,
  TrackSource,
} from 'livekit-server-sdk';
import { createRoomGuard, publishingCloses } from './room-guard';
import { createMediaService } from './service';
setupRitewayBun();

const room = 'r'.repeat(24);
const speaker = 's'.repeat(24);
const listener = 'l'.repeat(24);
const capture = 'c'.repeat(24);
const participants = () => [
  new ParticipantInfo({
    identity: speaker,
    permission: {
      canPublish: true,
      canSubscribe: true,
      canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE],
    },
  }),
  new ParticipantInfo({
    identity: listener,
    permission: {
      canPublish: true,
      canSubscribe: true,
      canPublishSources: [TrackSource.CAMERA],
    },
  }),
  new ParticipantInfo({
    identity: capture,
    kind: 4,
    permission: { canSubscribe: true, hidden: true },
  }),
  new ParticipantInfo({
    identity: 'stage-observer',
    permission: { canSubscribe: true, hidden: true },
  }),
];

describe('publishingCloses', () => {
  test('anyone who may publish is closed, and only publishing changes', () => {
    assert({
      given: 'a speaker, a camera-only listener and a hidden capture seat',
      should:
        'close the speaker’s microphone and camera and the listener’s camera, keeping subscriptions',
      actual: publishingCloses(participants().slice(0, 3)),
      expected: [speaker, listener].map((identity) => ({
        identity,
        permission: {
          canPublish: false,
          canSubscribe: true,
          canPublishData: false,
          canPublishSources: [],
          hidden: false,
          canUpdateMetadata: false,
        },
      })),
    });
    assert({
      given:
        'a publisher with no source list, which LiveKit reads as every source',
      should: 'be closed, never left with a default',
      actual: publishingCloses([
        new ParticipantInfo({
          identity: speaker,
          permission: { canPublish: true, canSubscribe: true },
        }),
      ]).map(({ permission }) => permission.canPublish),
      expected: [false],
    });
    assert({
      given: 'a hidden judge holding a microphone',
      should: 'stay hidden and subscribed once it is closed',
      actual: publishingCloses([
        new ParticipantInfo({
          identity: speaker,
          permission: {
            canPublish: true,
            canSubscribe: true,
            hidden: true,
            canPublishSources: [TrackSource.MICROPHONE],
          },
        }),
      ]).map(({ permission }) => [
        permission.canPublish,
        permission.hidden,
        permission.canSubscribe,
      ]),
      expected: [[false, true, true]],
    });
  });
});

describe('createRoomGuard', () => {
  const node = (
    calls: unknown[],
    overrides: Partial<{
      list: () => Promise<ParticipantInfo[]>;
      update: (identity: string) => Promise<ParticipantInfo>;
    }> = {},
  ) =>
    ({
      listParticipants: async (name: string) => {
        calls.push(['list', name]);
        return overrides.list ? overrides.list() : participants();
      },
      updateParticipant: async (
        name: string,
        identity: string,
        options: unknown,
      ) => {
        calls.push(['update', name, identity, options]);
        return overrides.update
          ? overrides.update(identity)
          : new ParticipantInfo({ identity });
      },
    }) as never;
  const guard = (clients: never[]) =>
    createRoomGuard({ room, urls: [], token: 't', callMs: 2_000, clients });

  test('it closes everyone who publishes in its room', async () => {
    const calls: unknown[] = [];
    const closed = await guard([node(calls)]).closePublishing();
    assert({
      given: 'a room with a speaker and a camera-only listener',
      should: 'list the room, then close those two alone',
      actual: [closed, calls.map((call) => (call as unknown[]).slice(0, 3))],
      expected: [
        2,
        [
          ['list', room],
          ['update', room, speaker],
          ['update', room, listener],
        ],
      ],
    });
  });

  test('a dead node costs nothing while another answers', async () => {
    const calls: unknown[] = [];
    const dead = node([], {
      list: () => Promise.reject(new ServerError('unavailable', 'down', 503)),
      update: () => Promise.reject(new ServerError('unavailable', 'down', 503)),
    });
    assert({
      given: 'one node down and one answering',
      should: 'close both publishers through the node that answers',
      actual: await guard([dead, node(calls)]).closePublishing(),
      expected: 2,
    });
  });

  test('a close settles only once every node’s write has', async () => {
    const order: string[] = [];
    let releaseSlow: () => void = () => {};
    const onlySpeaker = async () => participants().slice(0, 1);
    const slow = node([], {
      list: onlySpeaker,
      update: () =>
        new Promise<ParticipantInfo>((accept) => {
          releaseSlow = () => {
            order.push('slow write settled');
            accept(new ParticipantInfo({ identity: speaker }));
          };
        }),
    });
    const closing = guard([node([], { list: onlySpeaker }), slow])
      .closePublishing()
      .then(() => order.push('close reported'));
    await Bun.sleep(0);
    releaseSlow();
    await closing;
    assert({
      given: 'one node answering the close at once and another later',
      should: 'report the close only after the slower write has settled',
      actual: order,
      expected: ['slow write settled', 'close reported'],
    });
  });

  test('a room or speaker already gone has nothing left open', async () => {
    const missing = () =>
      Promise.reject(new ServerError('not_found', 'gone', 404));
    assert({
      given: 'a room LiveKit no longer has',
      should: 'close nothing and succeed',
      actual: await guard([node([], { list: missing })]).closePublishing(),
      expected: 0,
    });
    assert({
      given: 'a speaker who left between the list and the close',
      should: 'count it as closed',
      actual: await guard([node([], { update: missing })]).closePublishing(),
      expected: 2,
    });
  });

  test('a close that fails everywhere is never reported as closed', async () => {
    const down = () =>
      Promise.reject(new ServerError('unavailable', 'down', 503));
    await assertRejects({
      given: 'every node failing the close',
      should: 'reject as an infrastructure failure',
      actual: () => guard([node([], { update: down })]).closePublishing(),
      code: 'INFRASTRUCTURE',
    });
    await assertRejects({
      given: 'a credential LiveKit refuses',
      should: 'say the credential was refused',
      actual: () =>
        guard([
          node([], {
            list: () =>
              Promise.reject(new ServerError('unauthorized', 'no', 401)),
          }),
        ]).closePublishing(),
      code: 'AUTHORIZATION',
    });
  });
});

describe('guardToken', () => {
  test('a guard token administers one room and joins none', async () => {
    const config = {
      url: 'http://127.0.0.1:7880',
      apiKey: 'test-key',
      apiSecret: 'test-secret-test-secret-test-secret',
    };
    const token = await createMediaService({
      config,
      rooms: {} as never,
    }).guardToken(room, 600);
    const claims = await new TokenVerifier(
      config.apiKey,
      config.apiSecret,
    ).verify(token);
    assert({
      given: 'a guard token for one room',
      should: 'grant room administration for that room alone, for its lifetime',
      actual: [claims.video, (claims.exp ?? 0) - (claims.nbf ?? 0)],
      expected: [{ roomAdmin: true, room }, 600],
    });
  });
});
