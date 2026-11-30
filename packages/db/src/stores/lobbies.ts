import { readCompetitionAgeBand } from '../ladder-division-band';
import { readOfficialStandingLobbies } from '../official-standing-lobbies';
import { readOwnOpenRoomInvitation } from '../room-invitations/own-open';
import { resourcesOf } from '../resource-handles';
import type { DatabaseResources } from '../resources';
import { namedLaneOperations } from '../instrumented';

/**
 * Daisy's official standing lobbies, a member's competition age band, and
 * the newest Room invitation open to them (Room invitations' browse read),
 * on the browse lane.
 */
export const createLobbyStore = (resources: DatabaseResources) => {
  const { lane, eventSink } = resourcesOf(resources);
  const browse = lane('browse').database;
  return namedLaneOperations({
    readOfficialStandingLobbies: () => readOfficialStandingLobbies(browse),
    readCompetitionAgeBand: (userId: string, lobbyId?: string) =>
      readCompetitionAgeBand(browse, userId, lobbyId),
    readOwnOpenRoomInvitation: (input: {
      readonly inviteeActorId: string;
      readonly now: string;
    }) => readOwnOpenRoomInvitation(browse, input, eventSink),
  });
};
