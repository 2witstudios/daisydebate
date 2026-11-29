import { createAppError } from '@daisy/errors';
import { idSchema } from '@daisy/protocol/primitives';
import { RoomServiceClient, ServerError } from 'livekit-server-sdk';
import { OBSERVER_IDENTITY, parseMedia, participantSchema } from './contracts';
import { publicationPermission, roomPermissions } from './permissions';

type GuardRooms = Pick<
  RoomServiceClient,
  'listParticipants' | 'updateParticipant'
>;

/**
 * Each participant that may publish a microphone, with the same permission
 * less the microphone: cameras, subscriptions and hiding stay as granted.
 * Nothing here ever adds a source.
 */
export function microphoneCloses(participants: readonly unknown[]) {
  return participants.flatMap((raw) => {
    const read = publicationPermission(parseMedia(participantSchema, raw));
    if (!read.grants.publish.includes('microphone')) return [];
    return [
      {
        identity: read.identity,
        permission: roomPermissions({
          ...read.grants,
          publish: read.grants.publish.filter(
            (source) => source !== 'microphone',
          ),
        }),
      },
    ];
  });
}

const status = (error: unknown) =>
  error instanceof ServerError ? error.status : undefined;
const gone = (error: unknown) =>
  status(error) === 404 ||
  (error instanceof ServerError && error.code === 'not_found');
const refused = (error: unknown) =>
  status(error) === 401 || status(error) === 403;

/**
 * Every node at once: any node reaches any room, and both a read and a close
 * are safe to ask twice, so a dead node costs no extra call deadline. It
 * settles only once every node has answered or reached its own deadline, so
 * no duplicate write is still in flight when the guard reports a close. One
 * answer is enough; when none answers, a refusal of the credential is said as
 * one, and a room or participant no longer there as gone.
 */
async function onEveryNode<T>(
  clients: readonly GuardRooms[],
  work: (client: GuardRooms) => Promise<T>,
): Promise<T | 'gone'> {
  const settled = await Promise.allSettled(
    clients.map((client) => work(client)),
  );
  const answer = settled.find((result) => result.status === 'fulfilled');
  if (answer) return answer.value;
  const failures = settled.map((result) =>
    result.status === 'rejected' ? result.reason : undefined,
  );
  if (failures.some(gone)) return 'gone';
  if (failures.some(refused))
    throw createAppError('AUTHORIZATION', 'Guard credential refused');
  throw createAppError('INFRASTRUCTURE', 'Media service operation failed');
}

/**
 * The floor guard's one power over one room (LAUNCH-7): close every open
 * microphone. It holds a token for that room alone, never LiveKit's secret.
 */
export function createRoomGuard(input: {
  readonly room: string;
  /** LiveKit's server API, one per node. */
  readonly urls: readonly string[];
  readonly token: string;
  /** Each call's own deadline. */
  readonly callMs: number;
  /** One per URL, for tests; the SDK's client on the token otherwise. */
  readonly clients?: readonly GuardRooms[];
}) {
  const room = parseMedia(idSchema, input.room);
  const clients =
    input.clients ??
    input.urls.map(
      (url) =>
        new RoomServiceClient(url, undefined, undefined, {
          token: input.token,
          requestTimeout: input.callMs / 1_000,
          failover: false,
        }),
    );
  if (!clients.length) throw createAppError('VALIDATION');
  return {
    /** How many microphones it closed; it throws unless every one is closed. */
    async closeMicrophones() {
      const listed = await onEveryNode(clients, (client) =>
        client.listParticipants(room),
      );
      if (listed === 'gone') return 0;
      const closes = microphoneCloses(
        listed.filter(({ identity }) => identity !== OBSERVER_IDENTITY),
      );
      const settled = await Promise.allSettled(
        closes.map(({ identity, permission }) =>
          onEveryNode(clients, (client) =>
            client.updateParticipant(room, identity, { permission, name: '' }),
          ),
        ),
      );
      if (settled.some((result) => result.status === 'rejected'))
        throw createAppError(
          'INFRASTRUCTURE',
          'A microphone could not be closed',
        );
      return closes.length;
    },
  };
}
export type RoomGuard = ReturnType<typeof createRoomGuard>;
