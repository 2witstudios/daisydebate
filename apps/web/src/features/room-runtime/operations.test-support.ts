import { noLinkedAdults } from '../spectating/linked-adults';
import type { AiSeatAvailability } from '../round-runtime/worker-policy';
import { fixedIds } from '@daisy/clock';
import type { AccountAuthorizationFact } from '@daisy/auth/authorization';
import { createAppError } from '@daisy/errors';
import { type RoomAssemblyState } from '@daisy/protocol/room-contract';
import {
  oneOnOneDefinition,
  oneOnOneRankedSettings,
} from '@daisy/db/reference-formats';
import { resolveRoomConfiguration } from '@daisy/debate-engine';
import { createRoomRuntimeOperations, type Store } from './operations';
import { catalog, freestyleFacts } from './catalog-sources.test-support';
import { seatedListingEntry } from '../rooms/assembly.test-support';

export const caller = {
  userId: 'm4n6p8r2t4v6x8z1k3b5c7d9',
  actorId: 'a4n6p8r2t4v6x8z1k3b5c7d9',
};
export const account: AccountAuthorizationFact = {
  ...caller,
  member: true,
  beta: { state: 'approved' as const, revision: 1 },
  ageBand: 'adult' as const,
  restricted: false,
  erased: false,
  revision: 1,
};
export const now = '2026-10-10T12:00:00.000Z';
const resolved = resolveRoomConfiguration(
  oneOnOneDefinition,
  oneOnOneRankedSettings,
);
if (!resolved.ok)
  throw new Error('The reference one-on-one config must resolve');

export const state: RoomAssemblyState = {
  id: 'r4n6p8r2t4v6x8z1k3b5c7d9',
  version: 1,
  changeVersion: 1,
  title: 'A persisted casual room',
  topic: 'Cities should make transit free',
  visibility: 'public',
  hostActorId: caller.actorId,
  hostInherited: false,
  hostLabel: 'Member',
  seatHolds: [],
  status: 'assembling',
  capture: null,
  postRoundCall: false,
  formatId: 'one-on-one',
  formatVersion: 1,
  presetVersion: null,
  catalogFormat: { name: 'Custom format', role: null, leagues: [] },
  basis: null,
  competitionType: 'casual',
  lobbyId: 'l'.repeat(24),
  ageRule: 'adults',
  teamOneSide: 'affirmative',
  definition: oneOnOneDefinition,
  config: oneOnOneRankedSettings,
  executionPlan: resolved.roomPlan,
  rules: resolved.rules,
  participants: [
    {
      id: 'p4n6p8r2t4v6x8z1k3b5c7d9',
      actorId: caller.actorId,
      kind: 'human',
      label: 'Member',
      consentVersion: 0,
      teamOpen: false,
      positionOpen: false,
      consentCommandId: 'c4n6p8r2t4v6x8z1k3b5c7d9',
      seat: { kind: 'side', side: 'affirmative', slot: 0 },
      eligible: true,
    },
  ],
  roundRef: null,
};

export function makeOperations(
  overrides: Partial<Store> = {},
  aiSeats: boolean | AiSeatAvailability = false,
  /** Whether `bot-debates` is released for the caller's account. */
  botDebates = true,
) {
  let createInput: Parameters<Store['createRoomCommand']>[0] | null = null;
  const base = {
    databaseNow: async () => now,
    readRoundBotAdmissionStatus: async () => null,
    readRoomInvitations: async () => [],
    readOwnEntitlementGrants: async () => [],
    readOwnCasualJudgeAllowance: async () => ({
      kind: 'refuse',
      reason: 'free-limit-reached',
    }),
    readContentWaiverStanding: async () => 'signed',
    hasGuardianLobbyWaiver: async () => false,
    readMemberCardRatings: async () => [],
    readRatingBlindings: async () => [],
    listRoomCatalogSources: async (
      _caller: typeof caller,
      authorize: (fact: AccountAuthorizationFact) => boolean,
    ) => {
      if (!authorize(account)) throw createAppError('AUTHORIZATION');
      return catalog;
    },
    listRoomBots: async (
      _caller: typeof caller,
      authorize: (fact: AccountAuthorizationFact) => boolean,
    ) => {
      if (!authorize(account)) throw createAppError('AUTHORIZATION');
      return [
        {
          id: 'b4n6p8r2t4v6x8z1k3b5c7d9',
          actorId: 'b4n6p8r2t4v6x8z1k3b5c7d9',
          kind: 'bot' as const,
          label: 'Practice bot',
          eligible: true,
          aiRole: 'debater' as const,
          persona: 'A practice opponent',
          voice: 'neutral',
          difficulty: 'beginner' as const,
        },
        {
          id: 'h4n6p8r2t4v6x8z1k3b5c7d9',
          actorId: 'h4n6p8r2t4v6x8z1k3b5c7d9',
          kind: 'human' as const,
          label: 'Not a cast choice',
          eligible: true,
          persona: null,
          voice: null,
          difficulty: null,
        },
      ];
    },
    getFormatRevision: async () => null,
    getFormatSelectionFacts: async (tuple: {
      readonly formatId: string;
      readonly formatVersion: number;
      readonly presetVersion: number;
    }) =>
      tuple.formatId === 'freestyle' &&
      tuple.formatVersion === 1 &&
      tuple.presetVersion === 1
        ? freestyleFacts
        : null,
    readRoomCreateReceipt: async (input: {
      readonly caller: typeof caller;
      readonly commandId: string;
      readonly payloadDigest: string;
      readonly authorize: (fact: AccountAuthorizationFact) => boolean;
    }) => {
      if (!input.authorize(account)) throw createAppError('AUTHORIZATION');
      return null;
    },
    createRoomCommand: async (
      input: Parameters<Store['createRoomCommand']>[0],
    ) => {
      createInput = input;
      if (!input.authorize(account)) throw createAppError('AUTHORIZATION');
      return {
        commandId: input.commandId,
        roomId: state.id,
        resultingVersion: 1,
        roundRef: null,
        replayed: false,
      };
    },
    readRoomAssembly: async (
      _roomId: string,
      _caller: typeof caller,
      authorize: (
        view: RoomAssemblyState,
        fact: AccountAuthorizationFact,
      ) => boolean,
    ) => {
      if (!authorize(state, account)) throw createAppError('NOT_FOUND');
      return state;
    },
    readRoomAssemblyFacts: async (
      _roomId: string,
      _caller: typeof caller,
      authorize: (
        view: RoomAssemblyState,
        fact: AccountAuthorizationFact,
      ) => boolean,
    ) => {
      if (!authorize(state, account)) throw createAppError('NOT_FOUND');
      return {
        state,
        viewerAgeBand: account.ageBand,
        viewerCompetitionAgeBand: account.ageBand,
        viewerMayDebate: account.ageBand === 'adult',
        ratingPool: { lobbyId: state.lobbyId, ladderId: 'freestyle' },
      };
    },
    listRoomPage: async (
      _caller: typeof caller,
      _query: unknown,
      authorize: (
        fact: RoomAssemblyState,
        account: AccountAuthorizationFact,
      ) => boolean,
      authorizeCollection: (fact: AccountAuthorizationFact) => boolean,
    ) => {
      if (!authorizeCollection(account)) throw createAppError('AUTHORIZATION');
      return {
        rooms: authorize(state, account)
          ? [seatedListingEntry({ ...state, status: 'assembling' })]
          : [],
        nextCursor: null,
        retry: false,
      };
    },
    executeRoomCommand: async () => {
      throw new Error(
        'Command execution is outside this operation contract test',
      );
    },
    ...overrides,
  } as unknown as Store;
  const operations = createRoomRuntimeOperations({
    linkedAdults: noLinkedAdults,
    store: base,
    redis: {
      setRoomConsent: async () => undefined,
      readRoomConsent: async () => [{ actorId: caller.actorId, ttlMs: 60000 }],
    },
    ids: fixedIds([
      'c5n6p8r2t4v6x8z1k3b5c7d9',
      'r5n6p8r2t4v6x8z1k3b5c7d9',
      'f5n6p8r2t4v6x8z1k3b5c7d9',
    ]),
    consentTtlMs: () => 60_000,
    aiSeats: () =>
      typeof aiSeats === 'boolean'
        ? { debater: aiSeats, judge: aiSeats }
        : aiSeats,
    botDebatesReleased: async () => botDebates,
    botRelease: { keys: ['bot-debates'], decide: () => botDebates },
    botInterjectionRelease: {
      keys: ['bot-debates', 'bot-interjections'],
      decide: () => false,
    },
    betaGrantsPremium: true,
    entropy: () => '01'.repeat(32),
  });
  return {
    operations,
    store: base,
    createInput: () => createInput,
  };
}
