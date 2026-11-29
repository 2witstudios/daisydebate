import type { RoundCommandEnvelope } from '@daisy/protocol/round-command';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { caller } from '../room-runtime/operations.test-support';
import { createRoundRuntimeOperations } from './operations';

setupRitewayBun();

const envelope: RoundCommandEnvelope = {
  version: 1,
  commandId: 'e4n6p8r2t4v6x8z1k3b5c7d9',
  expectedVersion: 1,
  command: {
    type: 'yield',
    participantId: 's4n6p8r2t4v6x8z1k3b5c7d9',
    sequence: 0,
  },
};
const host = { kind: 'human' as const, actorId: caller.actorId };

const committing = (replayed: boolean) => {
  const moved: string[] = [];
  const ops = createRoundRuntimeOperations({
    nextSegmentId: () => 's4n6p8r2t4v6x8z1k3b5c7d9',
    store: {
      executeRoundCommand: async ({ roundId }) => ({
        commandId: envelope.commandId,
        roundId,
        resultingVersion: 2,
        replayed,
      }),
      executeRoundTick: async () => undefined as never,
    },
    floorMoved: (roundId) => {
      moved.push(roundId);
    },
  });
  return { ops, moved };
};

test('an accepted command tells media the floor may have moved, once it has committed', async () => {
  const accepted = committing(false);
  await accepted.ops.command(host, 'round', envelope);
  const replay = committing(true);
  await replay.ops.command(host, 'round', envelope);
  assert({
    given: 'an accepted command, then a replay of one',
    should: 'ask media to follow the floor for the first only',
    actual: [accepted.moved, replay.moved],
    expected: [['round'], []],
  });
});

test('a floor request that fails never fails the command', async () => {
  const ops = createRoundRuntimeOperations({
    nextSegmentId: () => 's4n6p8r2t4v6x8z1k3b5c7d9',
    store: {
      executeRoundCommand: async ({ roundId }) => ({
        commandId: envelope.commandId,
        roundId,
        resultingVersion: 2,
        replayed: false,
      }),
      executeRoundTick: async () => undefined as never,
    },
    floorMoved: () => {
      throw new Error('media is down');
    },
  });
  assert({
    given: 'a floor hook that throws',
    should: 'still return the receipt',
    actual: (await ops.command(host, 'round', envelope)).resultingVersion,
    expected: 2,
  });
});
