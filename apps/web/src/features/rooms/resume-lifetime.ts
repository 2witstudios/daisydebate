import { mayResumeTab, type ResumeOwnership } from './resume';
import {
  claimOwnership,
  heartbeatOwnership,
  isLateDisplacedWrite,
  readOwnership,
  readTakeover,
  recordTakeover,
  type ResumeTakeover,
  releaseOwnership,
  resumeOwnershipHeartbeatMs,
  sweepExpiredClaims,
} from './resume-ownership';

/** Advisory coordination only: server audience, attendance and grants remain authoritative. */
export function createResumeLifetime(input: {
  readonly actorId: string;
  readonly roundId: string;
  readonly tabId: string;
  readonly storage: Pick<
    Storage,
    'getItem' | 'setItem' | 'removeItem' | 'length' | 'key'
  >;
  readonly now: () => number;
  readonly subscribe: (listener: () => void) => () => void;
  /** Runs `tick` every `ms` until the returned cancel. */
  readonly schedule: (tick: () => void, ms: number) => () => void;
  /** Tab-local: names the document whose claim this tab's next document inherits. */
  readonly predecessor: {
    readonly read: () => string | null;
    readonly write: (tabId: string) => void;
    readonly clear: () => void;
  };
  /** Called once: the tab this one waited on left the Round. It never takes it. */
  readonly holderLeft: () => void;
  /** False must synchronously release this tab's media before any later attempt. */
  readonly changed: (owns: boolean) => void;
}) {
  let stopped = false;
  let owns: boolean | null = null;
  const publish = (value: boolean) => {
    if (owns === value) return;
    owns = value;
    input.changed(value);
  };
  /** `carried`: the predecessor document's takeover, which this one continues. */
  const claim = (carried: ResumeTakeover | null = null) => {
    const held = readOwnership(input.storage, input.actorId, input.roundId);
    const nowMs = input.now();
    claimOwnership({ ...input, nowMs });
    recordTakeover({
      ...input,
      ...(carried
        ? { displaced: carried.displaced, nowMs: carried.atMs }
        : {
            displaced: held.owner === input.tabId ? null : held.owner,
            nowMs,
          }),
    });
  };
  const lateOver = (takerTabId: string, held: ResumeOwnership) =>
    isLateDisplacedWrite(
      readTakeover(input.storage, input.actorId, input.roundId),
      takerTabId,
      held,
    );
  const check = () => {
    if (stopped) return;
    const held = readOwnership(input.storage, input.actorId, input.roundId);
    // The holder this tab displaced heartbeat or left once more on a read from
    // before the takeover. The takeover stands: it is written again, and that
    // holder steps down once it reads it (ISSUE-1617).
    const late = lateOver(input.tabId, held);
    if (held.left && held.owner !== input.tabId && !late) {
      stopTicking();
      input.holderLeft();
      return;
    }
    // Only a tab that took over can find a late write over its claim.
    if (late) {
      claimOwnership({ ...input, nowMs: input.now() });
      return;
    }
    const decision = mayResumeTab(input.tabId, held, input.now());
    if (decision === 'defer') {
      publish(false);
      return;
    }
    if (decision === 'take-over') claim();
    else heartbeatOwnership({ ...input, nowMs: input.now() });
    publish(true);
  };
  sweepExpiredClaims(input.storage, input.now());
  const inherited = input.predecessor.read();
  input.predecessor.clear();
  if (inherited !== null) {
    const held = readOwnership(input.storage, input.actorId, input.roundId);
    const prior = readTakeover(input.storage, input.actorId, input.roundId);
    // A reload right after a takeover continues it: the displaced holder's
    // late write may land before this document or after it.
    const carried = prior?.owner === inherited ? prior : null;
    if (held.owner === inherited || lateOver(inherited, held)) claim(carried);
  }
  const unsubscribe = input.subscribe(check);
  const cancel = input.schedule(check, resumeOwnershipHeartbeatMs);
  check();
  const stopTicking = () => {
    stopped = true;
    cancel();
    unsubscribe();
  };
  return {
    takeOver: () => {
      if (stopped) return;
      claim();
      check();
    },
    /** This document is navigating: only this tab's next document inherits. */
    handOff: () => {
      if (stopped) return;
      if (owns) input.predecessor.write(input.tabId);
      stopTicking();
    },
    stop: (release = true) => {
      if (stopped) return;
      stopTicking();
      if (release) releaseOwnership(input);
    },
  };
}
