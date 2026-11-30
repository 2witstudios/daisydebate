import { defineComposition } from '../../server/composition';
import { nowMs } from '@daisy/clock';
import {
  ADMITTED_AGE_BANDS,
  type AuthorizationPrincipal,
} from '@daisy/auth/authorization';
import { requireAuthorization } from '@daisy/auth/request-authorization';
import type { OwnCollectionFence } from '@daisy/db/authorization';
import type { App } from '../../server/app';
import { consumeOrThrow } from '../../server/rate-limit';
import { memberHttpBoundary } from '../auth/member-boundary';
import { createPresenceHandlers } from './handlers';
import { ONLINE_LEASES_MAX } from '@daisy/db/presence-people-list';
import { readPeopleList } from './people-list';
import { cachedScan } from './online-scan';
import { spectatorClockAt } from '../spectating/spectator-clock';
import { replayPublishedStandings } from '../ratings/replay-published-standings';
import { readChosen, setChosenStatus } from './setting';

/** Status changes per member per minute, Presence's own budget. */
const PRESENCE_RULE = { windowSeconds: 60, max: 30 } as const;
/** How long a process keeps its count of listed members (ISSUE-1595). */
const LISTED_MEMBERS_MS = 60_000;
/** People list reads per member per minute: rings, scrolling and a search box. */
const PEOPLE_LIST_RULE = { windowSeconds: 60, max: 240 } as const;

/** The decision over the member's own presence setting, on their locked account. */
const ownSetting =
  (
    principal: AuthorizationPrincipal,
    capability: 'social.presence.read' | 'social.presence.update',
  ): OwnCollectionFence<{ readonly actorId: string }> =>
  async ({ scope, account }) =>
    requireAuthorization({
      principal,
      capability,
      resource: { kind: 'presence_setting', actorId: scope.actorId },
      context: { account },
    });

/** The decision over the member's own view of the list, on their locked account. */
const ownList =
  (
    principal: AuthorizationPrincipal,
  ): OwnCollectionFence<{ readonly actorId: string }> =>
  async ({ scope, account }) =>
    requireAuthorization({
      principal,
      capability: 'social.people.list',
      resource: { kind: 'people_list', actorId: scope.actorId },
      context: { account },
    });

function composePresenceRoutes(app: App) {
  const onlineActorIds = cachedScan(
    () => app.redis.readOnlineActorIds(ONLINE_LEASES_MAX),
    () => nowMs(app.clock),
  );
  const listedMembers = cachedScan(
    () =>
      app.database.countListedMembers({
        now: app.clock.now(),
        admittedAgeBands: ADMITTED_AGE_BANDS,
      }),
    () => nowMs(app.clock),
    LISTED_MEMBERS_MS,
  );
  return createPresenceHandlers({
    boundary: memberHttpBoundary(app),
    websocketEndpoint: app.websocketEndpoint,
    set: (principal, status) =>
      setChosenStatus(principal, status, {
        clock: app.clock,
        limit: (actorId) =>
          consumeOrThrow(app.limiter, `presence:${actorId}`, PRESENCE_RULE),
        write: (scope, input) =>
          app.database.writeChosenStatus(
            scope,
            input,
            ownSetting(principal, 'social.presence.update'),
          ),
      }),
    read: (principal) =>
      readChosen(principal, {
        read: (scope) =>
          app.database.readChosenStatus(
            scope,
            ownSetting(principal, 'social.presence.read'),
          ),
      }),
    people: (principal, input) =>
      readPeopleList(principal, input, {
        now: () => app.clock.now(),
        limit: (actorId) =>
          consumeOrThrow(app.limiter, `people:${actorId}`, PEOPLE_LIST_RULE),
        onlineActorIds,
        listedMembers,
        activity: (actorIds) => app.redis.readActorsPresence(actorIds),
        page: (scope, page) =>
          app.database.readPeopleListPage(scope, page, ownList(principal)),
        cards: (actorIds) =>
          app.database.readMemberCards(
            actorIds,
            spectatorClockAt(app.clock.now()),
            replayPublishedStandings,
          ),
        blinded: (actorId) => app.database.readRatingBlindings(actorId),
        // Names and photos decorate the list; without them it shows usernames
        // and initials, never an error (the failed read is logged by the store).
        profiles: (actorIds) =>
          app.database.readPublicProfileCards(actorIds).catch(() => new Map()),
      }),
  });
}

/** presence: its route files bind here (`processRoute`). */
export const presenceComposition = defineComposition('presence', (app) =>
  composePresenceRoutes(app),
);
