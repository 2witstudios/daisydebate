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

/**
 * Whether web governs, as this process can tell. Until anything has been
 * read nothing is known, and nothing is guarded either. Instants are on this
 * process's monotonic clock.
 */
type Governance =
  | { readonly kind: 'unread' }
  | { readonly kind: 'governed'; readonly lapsesAtMs: number }
  | {
      readonly kind: 'lapsed';
      readonly lapsesAtMs: number;
      /** When this guard first saw the lapse. */
      readonly sinceMs: number;
    };

export type FloorGuardState = {
  readonly governance: Governance;
  readonly rooms: readonly GuardedRoom[];
  /** Which room asks web next while the database cannot be read: each in turn. */
  readonly probeTurn: number;
};

export const initialFloorGuard: FloorGuardState = {
  governance: { kind: 'unread' },
  rooms: [],
  probeTurn: 0,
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
      /** The closes this request tells web of; zero tells of none. */
      readonly closes: number;
    };

/** When governance lapses, by what is known so far; null when nothing is. */
const lapsesAtOf = (governance: Governance) =>
  governance.kind === 'unread' ? null : governance.lapsesAtMs;

/**
 * When governance lapses, from a read. The database's clock and governance
 * are compared there, then carried onto this process's clock from before the
 * read was sent, so the estimate is early rather than late. With no read, the
 * last estimate stands: an unreadable database counts down, it never extends.
 */
const lapsesAt = (state: FloorGuardState, read: GovernanceRead | null) =>
  read === null
    ? lapsesAtOf(state.governance)
    : read.governedUntilMs === null
      ? read.sentAtMs
      : read.sentAtMs + Math.max(0, read.governedUntilMs - read.dbNowMs);

/** Governance at `nowMs`, given when it lapses: a lapse keeps when it was first seen. */
const governanceAt = (
  previous: Governance,
  lapsesAtMs: number | null,
  nowMs: number,
): Governance =>
  lapsesAtMs === null
    ? { kind: 'unread' }
    : nowMs < lapsesAtMs
      ? { kind: 'governed', lapsesAtMs }
      : {
          kind: 'lapsed',
          lapsesAtMs,
          sinceMs: previous.kind === 'lapsed' ? previous.sinceMs : nowMs,
        };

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

/** Which rooms need a credential request while web governs, most urgent first. */
const credentialAsks = (rooms: readonly GuardedRoom[], nowMs: number) => {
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
  return rooms
    .flatMap((room) => {
      const order = due(room);
      return order === null ? [] : [{ room, order }];
    })
    .sort((a, b) => a.order - b.order)
    .slice(0, FLOOR_GUARD_ASKS_PER_PASS)
    .map(({ room }): FloorGuardEffect => ({
      kind: 'credential',
      roundId: room.roundId,
      sessionId: room.sessionId,
      closes: room.unreportedCloses,
    }));
};

/** One pass: the next state and what to do. */
export function floorGuardStep(
  state: FloorGuardState,
  read: GovernanceRead | null,
  nowMs: number,
): { readonly state: FloorGuardState; readonly effects: FloorGuardEffect[] } {
  const rooms = roomsFrom(state.rooms, read);
  const governance = governanceAt(
    state.governance,
    lapsesAt(state, read),
    nowMs,
  );
  const effects: FloorGuardEffect[] = [];
  switch (governance.kind) {
    case 'unread':
      break;
    case 'lapsed': {
      if (state.governance.kind !== 'lapsed')
        effects.push({
          kind: 'lapsed',
          lateMs: nowMs - governance.lapsesAtMs,
          rooms: rooms.length,
          uncovered: rooms
            .filter(
              (room) =>
                room.credential === null ||
                room.credential.usableUntilMs <= nowMs,
            )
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
      break;
    }
    case 'governed':
      if (state.governance.kind === 'lapsed')
        effects.push({
          kind: 'restored',
          durationMs: nowMs - state.governance.sinceMs,
        });
      effects.push(...credentialAsks(rooms, nowMs));
      break;
  }
  // The database unreadable: ask web itself, through one room's credential,
  // whether it still governs, so a fault of the worker's alone is not read as
  // web's (ADR 0943). Each pass asks through the next room, so one session
  // web refuses (it ended since the last read) cannot silence web's answer.
  // It tells of no close while the lapse lasts.
  const probe =
    read === null && rooms.length > 0
      ? rooms[state.probeTurn % rooms.length]
      : undefined;
  if (
    read === null &&
    probe &&
    !effects.some(
      (effect) =>
        effect.kind === 'credential' && effect.sessionId === probe.sessionId,
    )
  )
    effects.push({
      kind: 'credential',
      roundId: probe.roundId,
      sessionId: probe.sessionId,
      closes: governance.kind === 'lapsed' ? 0 : probe.unreportedCloses,
    });
  return {
    state: {
      governance,
      rooms,
      probeTurn: probe ? state.probeTurn + 1 : state.probeTurn,
    },
    effects,
  };
}

/**
 * Web definitely refused a room's credential: the session ended or is gone
 * since the last read. The guard stops guarding it, and stops asking through
 * it, until a read lists it again.
 */
export function credentialRefused(
  state: FloorGuardState,
  sessionId: string,
): FloorGuardState {
  return {
    ...state,
    rooms: state.rooms.filter((room) => room.sessionId !== sessionId),
  };
}

/**
 * Web answered a credential asked for at `askedAtMs`. It is kept only for the
 * room the session is still in, and counted from before it was asked. Web
 * has been told of the closes the request reported, and no later ones. Web's
 * own word on how long it still governs, counted from the same instant,
 * extends the estimate and never shortens it; the guard's next pass reads it.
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
  const vouched = answer.askedAtMs + answer.credential.governedForMs;
  const known = lapsesAtOf(state.governance);
  const governance: Governance =
    answer.credential.governedForMs > 0 && (known === null || vouched > known)
      ? state.governance.kind === 'lapsed'
        ? { ...state.governance, lapsesAtMs: vouched }
        : { kind: 'governed', lapsesAtMs: vouched }
      : state.governance;
  return {
    ...state,
    governance,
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

/** The guard closed this session's publishing; web is told once it governs again. */
export function publishingClosed(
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
