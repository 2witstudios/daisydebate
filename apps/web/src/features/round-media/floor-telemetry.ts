import { instantMs } from '@daisy/clock';
import { AsyncLocalStorage } from 'node:async_hooks';
import { floorClockOf, floorDueAt } from '@daisy/debate-engine/floor-instants';
import type { MediaOperationInput } from './operation-context';

/** Whose call ran a pass. */
type FloorMover =
  | 'tick'
  | 'browser'
  | 'capture'
  | 'command'
  | 'instant'
  /** The floor guard closed microphones in a lapse now over (LAUNCH-7.4). */
  | 'guard';
type OpenPass = {
  readonly roundId: string;
  readonly roomName: string;
  readonly mover: FloorMover;
  readonly startedAtMs: number;
  vendorCalls: number;
  vendorMs: number;
  permissionWrites: number;
  /** The grants this pass last read from LiveKit, by identity. */
  readonly seen: Map<string, readonly string[]>;
  /** The committed floor change the last authorized write acts on. */
  dueAtMs: number | null;
  /** When a floor request this pass serves asked for it: a commit, or its instant. */
  readonly askedAtMs: number | null;
  move: { readonly dueAtMs: number; readonly appliedAtMs: number } | null;
};
type Begin = MediaOperationInput['store']['beginMediaMutation'];
type BeginAll = MediaOperationInput['store']['beginMediaMutations'];
const MICROPHONE = 'microphone';

/** Whether LiveKit's answer changes who may use the microphone. */
const movesFloor = (
  before: readonly string[] | undefined,
  after: readonly string[],
) => before?.includes(MICROPHONE) !== after.includes(MICROPHONE);

/**
 * Server events for floor control (FLOOR-2), around the pass rather than in it:
 * it decorates the store and the vendor a pass already calls, so the reconcile
 * rules hold no measurement and cannot be changed by it. Opaque Round ids only.
 */
export function observeFloor(input: MediaOperationInput) {
  const movers = new AsyncLocalStorage<FloorMover>();
  /** Open passes by lease owner, which each fence names. */
  const passes = new Map<string, OpenPass>();
  let outsidePasses = 0;
  /**
   * Each session's latest floor request no pass here has claimed yet: its
   * instant, who asked, and when it was recorded. Another process may serve
   * it, so an entry older than a minute is dropped rather than kept for the
   * process's life.
   */
  const asked = new Map<
    string,
    {
      readonly atMs: number;
      readonly mover: 'command' | 'instant' | 'guard';
      readonly recordedMs: number;
    }
  >();
  const ASKED_TTL_MS = 60_000;
  const onRoom = (room: string) =>
    [...passes.values()].find((pass) => pass.roomName === room);
  const timed = async <T>(room: string, call: () => Promise<T>) => {
    const pass = onRoom(room);
    const startedAtMs = input.now();
    if (!pass) outsidePasses += 1;
    try {
      return await call();
    } finally {
      if (pass) {
        pass.vendorCalls += 1;
        pass.vendorMs += input.now() - startedAtMs;
      }
    }
  };
  const close = (owner: string) => {
    const pass = passes.get(owner);
    if (!pass) return;
    passes.delete(owner);
    const { roundId, mover, move } = pass;
    if (move)
      input.logger.log(
        'round.media.floor_moved',
        { roundId, mover, ...move },
        'A pass moved the floor at LiveKit',
      );
    input.logger.log(
      'round.media.pass',
      {
        roundId,
        mover,
        durationMs: input.now() - pass.startedAtMs,
        vendorCalls: pass.vendorCalls,
        vendorMs: pass.vendorMs,
        permissionWrites: pass.permissionWrites,
        vendorCallsOutsidePasses: outsidePasses,
      },
      'A reconcile pass finished',
    );
    outsidePasses = 0;
  };
  /** The floor change a pass's authorized write acts on, read under its lock. */
  const noteDue = (
    owner: string,
    context: Parameters<Parameters<Begin>[0]['authorize']>[0],
  ) => {
    const pass = passes.get(owner);
    if (!pass) return;
    const clockDue = floorDueAt(
      floorClockOf(context.round),
      instantMs(context.now),
    );
    pass.dueAtMs =
      pass.askedAtMs === null
        ? clockDue
        : Math.max(clockDue ?? -Infinity, pass.askedAtMs);
  };
  const beginMediaMutation: Begin = (begin) =>
    input.store.beginMediaMutation({
      ...begin,
      authorize: (context) => {
        noteDue(begin.owner, context);
        return begin.authorize(context);
      },
    });
  const beginMediaMutations: BeginAll = (begin) =>
    input.store.beginMediaMutations({
      ...begin,
      authorize: (context, intent) => {
        noteDue(begin.owner, context);
        return begin.authorize(context, intent);
      },
    });
  const observed: MediaOperationInput = {
    ...input,
    store: {
      ...input.store,
      beginMediaMutation,
      beginMediaMutations,
      requestMediaFloor: async (request) => {
        const floor = await input.store.requestMediaFloor(request);
        // Only a commit's, a timer's or the guard's resume names when the
        // floor moved; the tick's is when it noticed, which would hide a late
        // timer.
        const mover = movers.getStore();
        if (
          floor.kind === 'requested' &&
          (mover === 'command' || mover === 'instant' || mover === 'guard')
        ) {
          const recordedMs = input.now();
          for (const [sessionId, entry] of asked)
            if (recordedMs - entry.recordedMs > ASKED_TTL_MS)
              asked.delete(sessionId);
          asked.set(floor.sessionId, {
            atMs: instantMs(request.at ?? floor.requestedAt),
            mover,
            recordedMs,
          });
        }
        return floor;
      },
      claimMediaReconcile: async (request) => {
        const claim = await input.store.claimMediaReconcile(request);
        const entry = asked.get(request.sessionId);
        // Past its minute, another process served it: it names no pass here.
        const floorAsked =
          entry && input.now() - entry.recordedMs <= ASKED_TTL_MS
            ? entry
            : undefined;
        if (claim.kind === 'claimed' || entry !== floorAsked)
          asked.delete(request.sessionId);
        // A session's one polling loop claims for every waiter on it, so a
        // pass serving a floor request names who asked, not who started the
        // loop (FAST-11).
        if (claim.kind === 'claimed')
          passes.set(claim.fence.owner, {
            roundId: claim.roundId,
            roomName: claim.roomName,
            mover: floorAsked?.mover ?? movers.getStore() ?? 'browser',
            startedAtMs: input.now(),
            vendorCalls: 0,
            vendorMs: 0,
            permissionWrites: 0,
            seen: new Map(),
            dueAtMs: null,
            askedAtMs: floorAsked?.atMs ?? null,
            move: null,
          });
        return claim;
      },
      finishMediaReconcile: async (finish) => {
        try {
          return await input.store.finishMediaReconcile(finish);
        } finally {
          close(finish.owner);
        }
      },
    },
    media: {
      ...input.media,
      exists: (room) => timed(room, () => input.media.exists(room)),
      roomSid: (room) => timed(room, () => input.media.roomSid(room)),
      roomAnswers: (room) => timed(room, () => input.media.roomAnswers(room)),
      createRoom: (room) => timed(room, () => input.media.createRoom(room)),
      deleteRoom: (room) => timed(room, () => input.media.deleteRoom(room)),
      publicationPermissions: (room) =>
        timed(room, async () => {
          const current = await input.media.publicationPermissions(room);
          const pass = onRoom(room);
          for (const { identity, grants } of current)
            pass?.seen.set(identity, grants.publish);
          return current;
        }),
      permissions: (room, identity, grants) =>
        timed(room, async () => {
          await input.media.permissions(room, identity, grants);
          const pass = onRoom(room);
          if (!pass) return;
          pass.permissionWrites += 1;
          const publish = grants.publish;
          if (
            pass.dueAtMs !== null &&
            movesFloor(pass.seen.get(identity), publish)
          )
            pass.move = { dueAtMs: pass.dueAtMs, appliedAtMs: input.now() };
          pass.seen.set(identity, publish);
        }),
    },
  };
  return {
    input: observed,
    /** Runs `work` so a pass it starts names `mover`; unnamed work is a browser's. */
    asMover: <T>(mover: FloorMover, work: () => T): T =>
      movers.run(mover, work),
  };
}
