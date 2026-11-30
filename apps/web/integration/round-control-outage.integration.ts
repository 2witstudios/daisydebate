import { requireTestServices } from '@daisy/config';
import { repeatEvery } from '@daisy/worker';
import { hostWaits } from '@daisy/worker/host';
import { createId } from '@paralleldrive/cuid2';
import { roundIncidentPolicy } from '@daisy/protocol/round-incident-policy';
import { FLOOR_GOVERNANCE_LAPSE_MS } from '@daisy/protocol/floor-guard';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { decisionRelease as roundDecisionReleasePolicy } from '../src/features/notifications/decision-release';
import { roundTickProjection } from '../src/features/round-finalization/operations';
import {
  createFloorGovernance,
  startFloorGovernance,
} from '../src/features/round-media/floor-governance';
import { aiAdmissionOptions } from '../src/features/round-runtime/worker-policy';
import { openWebDatabase } from '../src/server/database';
import { createFaultProxy, throughProxy } from './fault-proxy';
import { withRoomRuntime } from './room-runtime.test-support';

setupRitewayBun();
const { databaseUrl } = requireTestServices(process.env);

/**
 * LAUNCH-8.3: web's own path to PostgreSQL is severed mid-speech, through a
 * fault proxy this suite owns (ADR 0034 forbids stopping the shared stack).
 * Web keeps running its two loops, as a live web process does: governance
 * renewal each second and the Round tick each 500 ms, both through the
 * severed path. Nothing else touches the Round. The suite reads and resets
 * through its own direct connection.
 */
type Fixture = Parameters<Parameters<typeof withRoomRuntime>[0]>[0];

/** Web, with its database behind the proxy: governance and the tick, as its processes run them. */
function severableWeb(roundId: string) {
  const target = new URL(databaseUrl!);
  const proxy = createFaultProxy({
    hostname: target.hostname,
    port: Number(target.port),
  });
  const store = openWebDatabase({
    waits: hostWaits,
    decisionRelease: roundDecisionReleasePolicy,
    url: throughProxy(databaseUrl!, proxy),
    nextActorId: createId,
    ...aiAdmissionOptions({ PREMIUM_BETA_GRANT: true }),
  });
  const governance = createFloorGovernance({
    waits: hostWaits,
    renew: (lapseMs) => store.floorGovernance.renewFloorGovernance(lapseMs),
  });
  // What each loop refused, kept so a failed proof says why rather than timing out.
  const failures: string[] = [];
  const failed = (loop: string) => (error: unknown) => {
    const line = `${loop}: ${error instanceof Error ? `${error.name} ${(error as { code?: string }).code ?? ''} ${error.message}` : String(error)}`;
    if (failures.length < 8 && !failures.includes(line)) failures.push(line);
  };
  const loops = [
    startFloorGovernance({
      governance,
      waits: hostWaits,
      failed: failed('governance'),
    }),
    repeatEvery({
      waits: hostWaits,
      everyMs: 500,
      runOnStart: true,
      run: () =>
        store.executeRoundTick({
          roundId,
          buildProjection: roundTickProjection(createId),
        }),
      failed: failed('tick'),
    }),
  ];
  return {
    proxy,
    failures,
    async stop() {
      for (const loop of loops) await loop.stop();
      proxy.close();
      await store.close();
    },
  };
}

/** The suite's Round, launched and inside its first speech. */
async function speaking(f: Fixture) {
  const assembled = await f.assemble();
  const launched = await f.command(f.host, assembled, { type: 'start-round' });
  const roundId = launched.view.roundRef!.id;
  const round = (await f.store.getRound(roundId))!;
  await f.sql`update rounds set started_at=least(started_at,clock_timestamp()-${round.rules.countdownMs + 1000}*interval '1 millisecond') where id=${roundId}`;
  return roundId;
}

/**
 * Governance as this suite found it, to put back afterwards: other suites share
 * the database, so it restores the instant it found and removes only the lapses
 * it caused.
 */
async function governanceAsFound(f: Fixture) {
  const [found] =
    (await f.sql`select governed_until, clock_timestamp() as now from media_floor_governance`) as {
      governed_until: Date;
      now: Date;
    }[];
  return async () => {
    await f.sql`update media_floor_governance set governed_until=${found!.governed_until}`;
    await f.sql`delete from media_floor_lapses where lapsed_from >= ${found!.now}`;
  };
}

type SpeechRow = {
  sequence: number;
  ended_at: Date | null;
  due_at: Date;
  returned_ms: number;
};
const firstSpeech = async (f: Fixture, roundId: string) =>
  (
    (await f.sql`select sequence, ended_at, due_at, returned_ms from round_segments where round_id=${roundId} order by sequence limit 1`) as SpeechRow[]
  )[0];
const roundRow = async (f: Fixture, roundId: string) =>
  (
    (await f.sql`select status, platform_ending, runtime_state->'incident' as incident from rounds where id=${roundId}`) as {
      status: string;
      platform_ending: string | null;
      incident: { phase: string; cause?: string; since?: string };
    }[]
  )[0]!;
const incidentRow = async (f: Fixture, roundId: string) =>
  (
    (await f.sql`select cause, detected_at, resume_point, resumed_at, ended_at, returned_ms from round_incidents where round_id=${roundId}`) as {
      cause: string;
      detected_at: Date;
      resume_point: Date | null;
      resumed_at: Date | null;
      ended_at: Date | null;
      returned_ms: number | null;
    }[]
  )[0];
const databaseNow = async (f: Fixture) =>
  ((await f.sql`select clock_timestamp() as now`) as { now: Date }[])[0]!.now;

/** Waits for a fact the loops bring about, within `withinMs`. */
async function until(fact: () => Promise<boolean>, withinMs: number) {
  const deadline = performance.now() + withinMs;
  while (!(await fact())) {
    if (performance.now() > deadline) return false;
    await Bun.sleep(100);
  }
  return true;
}

test('a database severed mid-speech holds the Round at the lapse, and its return resumes the speech with its time back (LAUNCH-8.3)', async () => {
  await withRoomRuntime(async (f) => {
    const restore = await governanceAsFound(f);
    const roundId = await speaking(f);
    const web = severableWeb(roundId);
    try {
      const opened = await until(
        async () => (await firstSpeech(f, roundId)) !== undefined,
        10_000,
      );
      assert({
        given: 'web ticking and renewing through the path the suite will sever',
        should: 'open the first speech and renew without a refusal',
        actual: { opened, failures: web.failures },
        expected: { opened: true, failures: [] },
      });
      const before = (await firstSpeech(f, roundId))!;
      const severedAt = await databaseNow(f);
      web.proxy.pause();
      // Past the lapse, and long enough that a running clock would visibly have moved.
      await Bun.sleep(FLOOR_GOVERNANCE_LAPSE_MS + 5_000);
      const during = await roundRow(f, roundId);
      web.proxy.resume();
      const restoredAt = await databaseNow(f);
      // A step already in flight at the return may still fail on its reconnect;
      // once the hold is taken, web is back, and nothing may refuse from then on.
      await until(
        async () => (await incidentRow(f, roundId)) !== undefined,
        30_000,
      );
      web.failures.length = 0;
      await until(
        async () => (await incidentRow(f, roundId))?.resumed_at != null,
        30_000,
      );
      const incident = await incidentRow(f, roundId);
      assert({
        given: 'the severed path restored',
        should:
          'hold and resume the Round, with web’s loops refusing nothing once the hold is taken',
        actual: {
          resumed: incident?.resumed_at != null,
          failures: web.failures,
        },
        expected: { resumed: true, failures: [] },
      });
      if (!incident) return;
      const after = (await firstSpeech(f, roundId))!;
      const heldFromMs = incident.detected_at.getTime() - severedAt.getTime();
      assert({
        given: 'web’s path to the database severed mid-speech',
        should: 'move nothing while it is severed',
        actual: during.incident.phase,
        expected: 'none',
      });
      assert({
        given: 'the path restored',
        should:
          'hold the Round as control_unreachable from the lapse, at most one lapse after the severance',
        actual: {
          cause: incident.cause,
          heldWithinLapse:
            heldFromMs >= 0 && heldFromMs <= FLOOR_GOVERNANCE_LAPSE_MS + 1_000,
        },
        expected: { cause: 'control_unreachable', heldWithinLapse: true },
      });
      assert({
        given: 'the hold counted down after web governed again',
        should:
          'resume the same speech, its end moved by exactly the time returned, from the resume point to the resume',
        actual: {
          sequence: after.sequence,
          open: after.ended_at === null,
          returned: after.returned_ms,
          moved: after.due_at.getTime() - before.due_at.getTime(),
          resumedAfterReturn:
            incident.resumed_at!.getTime() >= restoredAt.getTime(),
        },
        expected: {
          sequence: before.sequence,
          open: true,
          returned:
            incident.resumed_at!.getTime() - incident.resume_point!.getTime(),
          moved: after.returned_ms - before.returned_ms,
          resumedAfterReturn: true,
        },
      });
    } finally {
      await web.stop();
      await restore();
    }
  });
}, 120_000);

test('a database severed past the recovery bound ends the Round as the platform’s (LAUNCH-8.3)', async () => {
  await withRoomRuntime(async (f) => {
    const restore = await governanceAsFound(f);
    const roundId = await speaking(f);
    const web = severableWeb(roundId);
    try {
      const opened = await until(
        async () => (await firstSpeech(f, roundId)) !== undefined,
        10_000,
      );
      assert({
        given: 'web ticking and renewing through the path the suite will sever',
        should: 'open the first speech and renew without a refusal',
        actual: { opened, failures: web.failures },
        expected: { opened: true, failures: [] },
      });
      web.proxy.pause();
      await Bun.sleep(
        FLOOR_GOVERNANCE_LAPSE_MS + roundIncidentPolicy.recoveryBoundMs + 2_000,
      );
      web.proxy.resume();
      await until(
        async () => (await incidentRow(f, roundId)) !== undefined,
        30_000,
      );
      web.failures.length = 0;
      await until(
        async () => (await roundRow(f, roundId)).status !== 'active',
        30_000,
      );
      const round = await roundRow(f, roundId);
      const incident = await incidentRow(f, roundId);
      assert({
        given: 'web’s database back only after the recovery bound',
        should:
          'end the Round as the platform’s, held as control_unreachable, so it is refunded and unrated',
        actual: {
          status: round.status,
          ending: round.platform_ending,
          cause: incident?.cause,
          ended: incident?.ended_at != null,
          failures: web.failures,
        },
        expected: {
          status: 'abandoned',
          ending: 'recovery_bound',
          cause: 'control_unreachable',
          ended: true,
          failures: [],
        },
      });
    } finally {
      await web.stop();
      await restore();
    }
  });
}, 200_000);
