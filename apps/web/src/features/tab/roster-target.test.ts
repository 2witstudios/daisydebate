import { assert, setupRitewayBun, test } from 'riteway/bun';
import { resolveRosterTarget } from './roster-target';
import type { TabPrincipal } from './tab-principal';

setupRitewayBun();
const principal: TabPrincipal = {
  kind: 'user',
  userId: 'u'.repeat(24),
  actorId: 'a'.repeat(24),
};
const lobbyId = 'l'.repeat(24);
const input = { lobbyId, username: ' New_Judge ' };
const roster = (manageEntries: boolean, id = lobbyId) => ({
  entries: { lobbyId: id, capabilities: { manageEntries } },
});

test('roster discovery follows current authority', async () => {
  const calls: string[] = [];
  const target = 't'.repeat(24);
  const actorId = await resolveRosterTarget(principal, input, {
    readRoster: async (viewer, lobby) => {
      calls.push(`read:${viewer.userId}:${lobby}`);
      return roster(true);
    },
    discover: async (actor, username) => {
      calls.push(`discover:${actor}:${username}`);
      return target;
    },
  });
  assert({
    given: 'tab staff who manage entries naming an account',
    should:
      'read the roster first, then canonicalize the username for budgeted discovery',
    actual: [actorId, calls],
    expected: [
      target,
      [
        `read:${principal.userId}:${lobbyId}`,
        `discover:${principal.actorId}:new_judge`,
      ],
    ],
  });
});

test('a refused roster read never probes a username', async () => {
  const attempts = [];
  let probes = 0;
  for (const read of [null, roster(false), roster(true, 'o'.repeat(24))]) {
    attempts.push(
      await resolveRosterTarget(principal, input, {
        readRoster: async () => read,
        discover: async () => {
          probes += 1;
          return 't'.repeat(24);
        },
      }),
    );
  }
  attempts.push(
    await resolveRosterTarget(
      principal,
      { lobbyId, username: 'not a username!' },
      {
        readRoster: async () => roster(true),
        discover: async () => {
          probes += 1;
          return 't'.repeat(24);
        },
      },
    ),
  );
  assert({
    given:
      'no roster access, no entry management, another tournament’s roster, and a malformed username',
    should: 'refuse each before discovery spends a unit or probes an account',
    actual: [attempts, probes],
    expected: [[null, null, null, null], 0],
  });
});
