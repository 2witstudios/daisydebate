import {
  FLOOR_GUARD_CREDENTIAL_MARGIN_MS,
  FLOOR_GUARD_CREDENTIAL_MS,
  FLOOR_GUARD_CREDENTIAL_RENEW_MS,
  type FloorGuardCredential,
} from '@daisy/protocol/floor-guard';

/**
 * The floor guard's decisions (LAUNCH-7.3, ADR 0943), pure and total: what
 * one pass does, given what it read and this process's monotonic clock. The
 * runner (`floor-guard-run.ts`) carries out the effects and reports back.
 */

/** A media session not yet ended, by its current vendor room. */
export type GuardedSession = {
  readonly roundId: string;
  readonly sessionId: string;
  readonly room: string;
};

type Credential = {
  readonly room: string;
  readonly urls: readonly string[];
  readonly token: string;
  /** On this process's monotonic clock, short of the token's own end. */
  readonly usableUntilMs: number;
};

type GuardedRoom = GuardedSession & {
  readonly credential: Credential | null;
  /**
   * Closes made in a lapse and not yet told to web, which then asks for the
   * floor. A count, so a close made while a report is in flight is still told.
   */
  readonly unreportedCloses: number;
};

export type FloorGuardState = {
  /** When governance lapses on this process's clock; null before any read. */
  readonly lapsesAtMs: number | null;
  /** When the lapse in progress began; null while web governs. */
  readonly lapsedAtMs: number | null;
  readonly rooms: readonly GuardedRoom[];
};

export const initialFloorGuard: FloorGuardState = {
  lapsesAtMs: null,
  lapsedAtMs: null,
  rooms: [],
};

/** One read of the database: its clock, web's governance and the live sessions. */
export type GovernanceRead = {
  /** This process's clock just before the read was sent. */
  readonly sentAtMs: number;
  readonly dbNowMs: number;
  /** Null before any web process has renewed governance: nothing governs. */
  readonly governedUntilMs: number | null;
  readonly sessions: readonly GuardedSession[];
};

export type FloorGuardEffect =
  | {
      readonly kind: 'lapsed';
      /** How long ago governance lapsed, as best this process can tell. */
      readonly lateMs: number;
      readonly rooms: number;
      /** Live rooms the guard holds no usable credential for: it cannot close them. */
      readonly uncovered: readonly string[];
    }
  | { readonly kind: 'restored'; readonly durationMs: number }
  | {
      readonly kind: 'close';
      readonly sessionId: string;
      readonly credential: Credential;
    }
  | {
      readonly kind: 'credential';
      readonly roundId: string;
      readonly sessionId: string;
      /** Whether this request tells web of a close, and of how many. */
      readonly closed: boolean;
      readonly closes: number;
    };

/**
 * When governance lapses, from a read. The database's clock and governance
 * are compared there, then carried onto this process's clock from before the
 * read was sent, so the estimate is early rather than late. With no read, the
 * last estimate stands: an unreadable database counts down, it never extends.
 */
const lapsesAt = (state: FloorGuardState, read: GovernanceRead | null) =>
  read === null
    ? state.lapsesAtMs
    : read.governedUntilMs === null
      ? read.sentAtMs
      : read.sentAtMs + Math.max(0, read.governedUntilMs - read.dbNowMs);

/** The live rooms a read lists, keeping each one's credential while its room stays. */
const roomsFrom = (
  previous: readonly GuardedRoom[],
  read: GovernanceRead | null,
): readonly GuardedRoom[] =>
  read === null
    ? previous
    : read.sessions.map((session) => {
        const known = previous.find(
          (room) => room.sessionId === session.sessionId,
        );
        return {
          ...session,
          credential:
            known?.credential?.room === session.room ? known.credential : null,
          unreportedCloses: known?.unreportedCloses ?? 0,
        };
      });

/** The most credentials one pass asks web for. */
export const FLOOR_GUARD_ASKS_PER_PASS = 16;

const usable = (room: GuardedRoom, nowMs: number) =>
  room.credential !== null && room.credential.usableUntilMs > nowMs;

/** One pass: the next state and what to do. */
export function floorGuardStep(
  state: FloorGuardState,
  read: GovernanceRead | null,
  nowMs: number,
): { readonly state: FloorGuardState; readonly effects: FloorGuardEffect[] } {
  const lapsesAtMs = lapsesAt(state, read);
  const rooms = roomsFrom(state.rooms, read);
  const lapsed = lapsesAtMs !== null && nowMs >= lapsesAtMs;
  const effects: FloorGuardEffect[] = [];
  if (lapsed) {
    if (state.lapsedAtMs === null)
      effects.push({
        kind: 'lapsed',
        lateMs: nowMs - lapsesAtMs,
        rooms: rooms.length,
        uncovered: rooms
          .filter((room) => !usable(room, nowMs))
          .map((room) => room.sessionId),
      });
    // Every pass while the lapse lasts: a participant can rejoin on a token
    // LiveKit refreshed before the close, and nothing else will close it.
    for (const room of rooms)
      if (room.credential !== null && room.credential.usableUntilMs > nowMs)
        effects.push({
          kind: 'close',
          sessionId: room.sessionId,
          credential: room.credential,
        });
  } else {
    if (state.lapsedAtMs !== null)
      effects.push({ kind: 'restored', durationMs: nowMs - state.lapsedAtMs });
    // A report of a close first, then a room with no credential, then a renewal;
    // a few each pass, so a restart among many sessions never floods web.
    const due = (room: GuardedRoom) =>
      room.unreportedCloses > 0
        ? 0
        : room.credential === null
          ? 1
          : room.credential.usableUntilMs - nowMs <
              FLOOR_GUARD_CREDENTIAL_RENEW_MS
            ? 2
            : null;
    const asks = rooms
      .flatMap((room) => {
        const order = due(room);
        return order === null ? [] : [{ room, order }];
      })
      .sort((a, b) => a.order - b.order)
      .slice(0, FLOOR_GUARD_ASKS_PER_PASS);
    for (const { room } of asks)
      effects.push({
        kind: 'credential',
        roundId: room.roundId,
        sessionId: room.sessionId,
        closed: room.unreportedCloses > 0,
        closes: room.unreportedCloses,
      });
  }
  return {
    state: {
      lapsesAtMs,
      lapsedAtMs: lapsed ? (state.lapsedAtMs ?? nowMs) : null,
      rooms,
    },
    effects,
  };
}

/**
 * Web answered a credential asked for at `askedAtMs`. It is kept only for the
 * room the session is still in, and counted from before it was asked. Web
 * has been told of the closes the request reported, and no later ones.
 */
export function credentialIssued(
  state: FloorGuardState,
  answer: {
    readonly askedAtMs: number;
    /** How many closes the request told web of. */
    readonly reportedCloses: number;
    readonly credential: FloorGuardCredential;
  },
): FloorGuardState {
  return {
    ...state,
    rooms: state.rooms.map((room) =>
      room.sessionId !== answer.credential.sessionId ||
      room.room !== answer.credential.room
        ? room
        : {
            ...room,
            credential: {
              room: answer.credential.room,
              urls: answer.credential.urls,
              token: answer.credential.token,
              usableUntilMs:
                answer.askedAtMs +
                FLOOR_GUARD_CREDENTIAL_MS -
                FLOOR_GUARD_CREDENTIAL_MARGIN_MS,
            },
            unreportedCloses: Math.max(
              0,
              room.unreportedCloses - answer.reportedCloses,
            ),
          },
    ),
  };
}

/** The guard closed this session's microphones; web is told once it governs again. */
export function microphonesClosed(
  state: FloorGuardState,
  sessionId: string,
): FloorGuardState {
  return {
    ...state,
    rooms: state.rooms.map((room) =>
      room.sessionId === sessionId
        ? { ...room, unreportedCloses: room.unreportedCloses + 1 }
        : room,
    ),
  };
}
