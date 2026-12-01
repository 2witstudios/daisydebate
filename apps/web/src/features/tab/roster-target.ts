import { idSchema } from '@daisy/protocol/primitives';
import { parseUsername } from '@daisy/protocol/username';
import type { HostRosterView } from '@daisy/protocol/lobby/entry-read';
import type { DiscoverActor } from '../account/username-discovery';
import type { TabPrincipal } from './tab-principal';

export type RosterTargetInput = {
  readonly lobbyId: string;
  readonly username: string;
};

type RosterAccess = {
  readonly entries: Pick<HostRosterView['entries'], 'lobbyId' | 'capabilities'>;
};

export type RosterTargetDependencies = {
  readonly readRoster: (
    principal: TabPrincipal,
    lobbyId: string,
  ) => Promise<RosterAccess | null>;
  readonly discover: DiscoverActor;
};

/**
 * Resolve the account tab staff name for an entry or a judge invitation,
 * only after their authority over the tournament's roster holds now.
 */
export async function resolveRosterTarget(
  principal: TabPrincipal,
  input: RosterTargetInput,
  dependencies: RosterTargetDependencies,
): Promise<string | null> {
  if (principal.actorId === null || !idSchema.safeParse(input.lobbyId).success)
    return null;
  const roster = await dependencies.readRoster(principal, input.lobbyId);
  if (
    roster === null ||
    roster.entries.lobbyId !== input.lobbyId ||
    !roster.entries.capabilities.manageEntries
  )
    return null;
  const parsed = parseUsername(input.username);
  return parsed.ok
    ? dependencies.discover(principal.actorId, parsed.username)
    : null;
}
