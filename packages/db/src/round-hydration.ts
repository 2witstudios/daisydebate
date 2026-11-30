import { instantMs } from '@daisy/clock';
import { currentRoundParticipant } from './round-current-participant';
import { createAppError } from '@daisy/errors';
import {
  isRoundLifecycle,
  type RoundLifecycle,
} from '@daisy/protocol/round-lifecycle';
import { loadRoundOpening, type StoredOpening } from './round-opening-read';
import type {
  CompetitionType,
  RoundStage,
  RuntimeCheckpoint,
} from '@daisy/protocol/round';
import type { RoundJudging } from '@daisy/protocol/ballot-definition';
import type {
  RoundControl,
  RoundParticipantSeat,
} from '@daisy/protocol/runtime';
import { isRoundRunning } from '@daisy/protocol/round';
import { readRoundControl } from './round-control-read';
import type { RoundRules, SegmentType } from '@daisy/protocol/format';
import { and, eq } from 'drizzle-orm';
import { seatOfColumns, seatRowOrder } from './seat-columns';
import { actors } from './schema/actors';
import { roundParticipants } from './schema/round-participants';
import { roundSegments } from './schema/round-segments';
import { rounds } from './schema/rounds';
import { inTransaction, type Tx, type TxSource } from './tx';
import type { RoundOutcome } from '@daisy/protocol/round-outcome';
import type { SideKey } from '@daisy/protocol/seats';

/**
 * A round hydrated for the runtime (ADR 0058 §4): the durable rows plus the
 * frozen rules and the checkpoint, everything `createRoundRuntime` needs.
 */
export type RoundHydration = RoundLifecycle & {
  readonly id: string;
  readonly competitionType: CompetitionType;
  readonly formatId: string;
  readonly formatVersion: number;
  /** Null until a draw's reveal; never null on an active Round. */
  readonly resolution: string | null;
  /** The opening and its secret seed, only while the Round is in it. */
  readonly opening: StoredOpening | null;
  readonly currentStage: RoundStage | null;
  /** Whether bots interject, frozen at Start round (BOTI-6, `rounds.bot_interjections`). */
  readonly botInterjections: boolean;
  /** When the Round was launched (its row's creation), on the database clock. */
  readonly launchedAt: string;
  /** Whether web governed the Round since it launched (LAUNCH-8.1); read only while it runs. */
  readonly control: RoundControl;
  readonly rules: RoundRules;
  /** What the Round is judged on, frozen when it launched (TAB-6.11). */
  readonly judging: RoundJudging;
  readonly checkpoint: RuntimeCheckpoint;
  readonly version: number;
  readonly participants: readonly RoundParticipantSeat[];
  readonly segments: readonly {
    readonly id: string;
    readonly sequence: number;
    readonly type: SegmentType;
    readonly rulesSegmentKey: string;
    readonly startedAt: string;
    readonly endedAt: string | null;
    readonly durationMs: number;
    readonly returnedMs: number;
  }[];
};

/** A Round's segment rows in order, timestamps as ISO strings. */
export async function segmentRows(
  tx: Tx,
  roundId: string,
): Promise<RoundHydration['segments']> {
  const rows = await tx
    .select({
      id: roundSegments.id,
      sequence: roundSegments.sequence,
      type: roundSegments.type,
      rulesSegmentKey: roundSegments.rulesSegmentKey,
      startedAt: roundSegments.startedAt,
      endedAt: roundSegments.endedAt,
      durationMs: roundSegments.durationMs,
      returnedMs: roundSegments.returnedMs,
    })
    .from(roundSegments)
    .where(eq(roundSegments.roundId, roundId))
    .orderBy(roundSegments.sequence);
  return rows.map((segment) => ({
    ...segment,
    startedAt: segment.startedAt.toISOString(),
    endedAt: segment.endedAt?.toISOString() ?? null,
  }));
}

/**
 * A Round row's lifecycle columns as the one lifecycle its status holds.
 * `rounds_lifecycle_check` holds this for every stored row, so a row that
 * breaks it is corruption.
 */
export const roundLifecycleOfRow = (
  row: Pick<
    typeof rounds.$inferSelect,
    | 'status'
    | 'startedAt'
    | 'completedAt'
    | 'winningSide'
    | 'ranking'
    | 'rulesSnapshot'
  >,
): RoundLifecycle => {
  const lifecycle = {
    status: row.status,
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    outcome: outcomeOfColumns(row, row.rulesSnapshot),
  };
  if (!isRoundLifecycle(lifecycle))
    throw createAppError(
      'INVARIANT',
      'Round lifecycle is not one its status holds',
    );
  return lifecycle;
};

/** A Round that has ended holds nothing more. */
const over: RoundControl = { lapses: [] };

/** The end of the Round's last finished hold, from its stored checkpoint. */
const heldUntilMs = (checkpoint: RuntimeCheckpoint) =>
  checkpoint.clock_stops.reduce(
    (latest, stop) => Math.max(latest, instantMs(stop.to)),
    Number.NEGATIVE_INFINITY,
  );

/** How often a read is taken again when a write lands between its statements. */
const HYDRATION_ATTEMPTS = 4;

/**
 * The Round and its child rows as one revision. The rows are read by separate
 * statements, and outside a snapshot or the Round's lock a projection can
 * commit between them, which would pair one revision's stage and checkpoint
 * with the next one's segments. Every such write advances the Round's version,
 * so a read whose version moved is taken again.
 */
export async function hydrateRoundRows(
  tx: Tx,
  id: string,
): Promise<RoundHydration | null> {
  for (let attempt = 0; attempt < HYDRATION_ATTEMPTS; attempt += 1) {
    const read = await readRoundRows(tx, id);
    if (read === null) return null;
    const [after] = await tx
      .select({ version: rounds.version })
      .from(rounds)
      .where(eq(rounds.id, id))
      .limit(1);
    if (after?.version === read.version) return read;
  }
  throw createAppError(
    'INFRASTRUCTURE',
    'The Round kept changing while it was read',
  );
}

async function readRoundRows(
  tx: Tx,
  id: string,
): Promise<RoundHydration | null> {
  const [row] = await tx
    .select()
    .from(rounds)
    .where(eq(rounds.id, id))
    .limit(1);
  if (!row) return null;
  const seats = await tx
    .select({
      id: roundParticipants.id,
      actorId: roundParticipants.actorId,
      seatKind: roundParticipants.seatKind,
      side: roundParticipants.side,
      slot: roundParticipants.slot,
      actorKind: actors.kind,
    })
    .from(roundParticipants)
    .innerJoin(actors, eq(actors.id, roundParticipants.actorId))
    .where(
      and(
        eq(roundParticipants.roundId, id),
        currentRoundParticipant(roundParticipants.id),
      ),
    )
    .orderBy(...seatRowOrder(roundParticipants));
  const participants = seats.map(({ id, actorId, actorKind, ...seat }) => ({
    id,
    actorId,
    seat: seatOfColumns(seat),
    kind: actorKind,
  }));
  const segments = await segmentRows(tx, id);
  const control = isRoundRunning(row.status)
    ? await readRoundControl(tx, {
        id: row.id,
        launchedAtMs: row.createdAt.getTime(),
        heldUntilMs: heldUntilMs(row.runtimeState),
      })
    : over;
  return {
    ...roundLifecycleOfRow(row),
    opening: await loadRoundOpening(tx, row),
    id: row.id,
    competitionType: row.competitionType,
    formatId: row.formatId,
    formatVersion: row.formatVersion,
    resolution: row.resolution,
    currentStage: row.currentStage,
    botInterjections: row.botInterjections,
    launchedAt: row.createdAt.toISOString(),
    control,
    rules: row.rulesSnapshot,
    judging: row.judging,
    checkpoint: row.runtimeState,
    version: row.version,
    participants,
    segments,
  };
}

export async function hydrateRound(
  database: TxSource,
  id: string,
): Promise<RoundHydration | null> {
  return inTransaction(database, (tx) => hydrateRoundRows(tx, id), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}

/**
 * A Round's outcome as its row stores it (TAB-6.2): the winning side, or a
 * ranking's places; `rounds_outcome_check` holds at most one. A ranking's
 * subject (sides or speakers) is the frozen rules' outcome, so it is not
 * stored twice.
 */
export type OutcomeColumns = {
  readonly winningSide: SideKey | null;
  readonly ranking: readonly (readonly string[])[] | null;
};

/** The outcome a Round row holds, read against its frozen rules. */
export const outcomeOfColumns = (
  row: OutcomeColumns,
  rules: Pick<RoundRules, 'outcome'>,
): RoundOutcome | null => {
  if (row.winningSide !== null && row.ranking !== null)
    throw createAppError('INVARIANT', 'A Round has one outcome');
  if (row.winningSide !== null)
    return { kind: 'winner', side: row.winningSide };
  if (row.ranking === null) return null;
  if (rules.outcome.kind !== 'ranking')
    throw createAppError('INVARIANT', 'Only a ranking Round stores places');
  return { kind: 'ranking', of: rules.outcome.of, places: row.ranking };
};

/** The columns an outcome is stored in. */
export const columnsOfOutcome = (
  outcome: RoundOutcome | null,
): Required<Pick<typeof rounds.$inferInsert, 'winningSide' | 'ranking'>> => ({
  winningSide: outcome?.kind === 'winner' ? outcome.side : null,
  ranking:
    outcome?.kind === 'ranking'
      ? outcome.places.map((place) => [...place])
      : null,
});
