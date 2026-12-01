import { instantMs } from '@daisy/clock';
import { FLOOR_GOVERNANCE_LAPSE_MS } from '@daisy/protocol/floor-guard';
import { roundIncidentPolicy } from '@daisy/protocol/round-incident-policy';
import type { Browser } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { createRoomLaunchAccounts } from './support/room-launch-accounts';
import {
  createHumanBallotRound,
  postRoundCommand,
  readBallotRound,
} from './support/human-ballot-round';
import {
  actualSpeech,
  enterSpeech,
  healthyAttendance,
  receiptAfterReload,
} from './support/attendance-browser';
import { authenticatedAttendanceSocket } from './support/attendance-socket';
import { drillEvidence } from './support/node-kill-drill-evidence';
import {
  controlLaunch,
  closeSettledLaunchContexts,
} from './support/room-launch-settled';

/**
 * LAUNCH-8.4 and LAUNCH-8.5: one live Round, two debaters in the room with
 * media, and one of Daisy's own services crashed (SIGKILL, not a drain)
 * mid-speech, then started again. What each crash may do to the Round is the
 * promise in docs/operations/production-runbook.md ("When a component dies").
 */
async function liveSpeech(browser: Browser) {
  const accounts = await createRoomLaunchAccounts(browser, 4);
  const host = accounts.members[0]!.context;
  const round = await createHumanBallotRound(accounts.members);
  const speech = await actualSpeech(host.request, round.id);
  // Both debaters in the room: the speaker's absence must never be what the proof measures.
  const speaker = await enterSpeech(
    host,
    round.id,
    'speaker in the room before the crash',
  );
  const opponent = await enterSpeech(
    accounts.members[1]!.context,
    round.id,
    'opponent in the room before the crash',
  );
  await authenticatedAttendanceSocket(opponent.connections, round.id);
  // Media settled first: an empty vendor room is a LiveKit incident, not this one.
  await Promise.all([speaker.mediaSettled, opponent.mediaSettled]);
  await healthyAttendance(round.id);
  return { accounts, host, round, speech, speaker, opponent };
}

/** No seat forfeited and the Round was not abandoned: an outage of Daisy's own is never a member's. */
const nobodyForfeited = (decisions: readonly { decision: string }[]) =>
  decisions.every(
    (row) => row.decision !== 'forfeit' && row.decision !== 'abandoned',
  );

test('web crashed mid-speech holds the Round, and its return resumes the same speech with its time back and forfeits nobody (LAUNCH-8.4)', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { accounts, host, round, speech } = await liveSpeech(browser);
  let down = false;
  try {
    await controlLaunch('kill-web');
    down = true;
    // Well past the lapse, well inside the recovery bound.
    const outageMs = FLOOR_GOVERNANCE_LAPSE_MS + 10_000;
    expect(outageMs).toBeLessThan(roundIncidentPolicy.recoveryBoundMs);
    await new Promise((resolve) => setTimeout(resolve, outageMs));
    const during = await drillEvidence(round.id);
    await controlLaunch('start-web');
    down = false;
    // The hold opens on web's first step and counts down from its return.
    await expect
      .poll(async () => (await drillEvidence(round.id)).returnedMs, {
        timeout: 60_000,
        intervals: [500],
      })
      .toBeGreaterThan(0);
    const after = await drillEvidence(round.id);
    const view = await readBallotRound(host.request, round.id);
    const resumed = view.segments.find((segment) => segment.id === speech.id);
    expect({
      movedWhileDown: during.segments.find((row) => row.id === speech.id)
        ?.endedAt,
      status: after.status,
      causes: after.causes,
      speechOpen: resumed?.endedAt,
      // At least the time web was down past its lapse came back to the speech.
      returnedEnough:
        (resumed?.returnedMs ?? 0) >= outageMs - FLOOR_GOVERNANCE_LAPSE_MS,
      held: view.checkpoint?.clock_stops.length,
      nobodyForfeited: nobodyForfeited(after.adjudications),
    }).toEqual({
      movedWhileDown: null,
      status: 'active',
      causes: ['control_unreachable'],
      speechOpen: null,
      returnedEnough: true,
      held: 1,
      nobodyForfeited: true,
    });
  } finally {
    try {
      if (down) await controlLaunch('start-web');
    } finally {
      await closeSettledLaunchContexts(accounts);
    }
  }
});

test('realtime crashed mid-Round leaves the Round untouched, and the page’s live connection is back within its backoff (LAUNCH-8.5)', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { accounts, round, speech, opponent } = await liveSpeech(browser);
  let down = false;
  try {
    const before = await drillEvidence(round.id);
    await controlLaunch('kill-realtime');
    down = true;
    await expect
      .poll(() =>
        opponent.connections
          .filter((row) => row.ready)
          .every((row) => row.closed),
      )
      .toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const during = await drillEvidence(round.id);
    await controlLaunch('start-realtime');
    down = false;
    // A killed socket reconnects with full jitter capped at 30 s (connection-store backoff).
    await expect
      .poll(
        () => opponent.connections.some((row) => row.ready && !row.closed),
        { timeout: 40_000, intervals: [250] },
      )
      .toBe(true);
    await authenticatedAttendanceSocket(opponent.connections, round.id, 2);
    const after = await drillEvidence(round.id);
    const startedAt = (evidence: typeof before) =>
      evidence.segments.find((row) => row.id === speech.id)?.startedAt;
    expect({
      incidents: [during.incidents, after.incidents],
      clock: [startedAt(during), startedAt(after)],
      status: after.status,
      nobodyForfeited: nobodyForfeited(after.adjudications),
    }).toEqual({
      incidents: [0, 0],
      clock: [startedAt(before), startedAt(before)],
      status: 'active',
      nobodyForfeited: true,
    });
  } finally {
    try {
      if (down) await controlLaunch('start-realtime');
    } finally {
      await closeSettledLaunchContexts(accounts);
    }
  }
});

test('Redis severed, stalled and emptied mid-speech leaves the Round untouched, and both members keep reading it and acting in it (LAUNCH-8.8d)', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const { accounts, host, round, speech, speaker, opponent } =
    await liveSpeech(browser);
  let faulted = false;
  try {
    const before = await drillEvidence(round.id);
    /**
     * What a member can still do while Redis is down: read the Round, send it
     * a command, and re-enter the room, whose check-in is the member's own act
     * and whose media entry is the Round's. The command is malformed on
     * purpose: it spends the Round's command budget, then is refused for its
     * shape (400), never for Redis (503), and changes nothing.
     */
    const memberSurface = async () => {
      const view = await readBallotRound(host.request, round.id);
      const command = await postRoundCommand(
        host.request,
        round.id,
        view.version,
        { type: 'not-a-round-command' },
      );
      const media = opponent.page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
          `/api/rounds/${round.id}/media/reconcile`,
        { timeout: 30_000 },
      );
      const receipt = await receiptAfterReload(opponent.page, round.id);
      return {
        read: view.id,
        command: command.status(),
        checkedIn: receipt.roundId,
        mediaEntered: (await media).status(),
      };
    };
    const surfaces: unknown[] = [];
    for (const fault of ['sever-redis', 'stall-redis'] as const) {
      await controlLaunch(fault);
      faulted = true;
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      surfaces.push(await memberSurface());
      await controlLaunch('restore-redis');
      faulted = false;
    }
    await controlLaunch('flush-redis');
    surfaces.push(await memberSurface());
    // The speaker's page is still in the room and answers the Round as it is.
    await expect(
      speaker.page.getByText('Reconnecting to the round'),
    ).toHaveCount(0, { timeout: 30_000 });
    const after = await drillEvidence(round.id);
    const startedAt = (evidence: typeof before) =>
      evidence.segments.find((row) => row.id === speech.id)?.startedAt;
    const reached = {
      read: round.id,
      command: 400,
      checkedIn: round.id,
      mediaEntered: 200,
    };
    expect({
      surfaces,
      incidents: after.incidents,
      returnedMs: after.returnedMs,
      clock: startedAt(after),
      status: after.status,
      nobodyForfeited: nobodyForfeited(after.adjudications),
    }).toEqual({
      surfaces: [reached, reached, reached],
      incidents: 0,
      returnedMs: 0,
      clock: startedAt(before),
      status: 'active',
      nobodyForfeited: true,
    });
  } finally {
    try {
      if (faulted) await controlLaunch('restore-redis');
    } finally {
      await closeSettledLaunchContexts(accounts);
    }
  }
});

test('the capture worker killed mid-speech leaves the Round untouched, and the worker that takes its session over records the span as a capture lapse (LAUNCH-8.9c)', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const { accounts, round, speech } = await liveSpeech(browser);
  let down = false;
  try {
    // A worker holds the session before the kill, so what follows is a takeover.
    await expect
      .poll(async () => (await drillEvidence(round.id)).captureEpoch, {
        timeout: 30_000,
        intervals: [500],
      })
      .toBeGreaterThan(0);
    const before = await drillEvidence(round.id);
    // The database's own instant just before the kill: a lapse ending later is this one.
    const killedAt = instantMs(before.observedAt);
    await controlLaunch('kill-capture');
    down = true;
    // Past the dead worker's 15 s lease, so the next one takes the session over.
    await new Promise((resolve) => setTimeout(resolve, 20_000));
    const during = await drillEvidence(round.id);
    await controlLaunch('start-capture');
    down = false;
    // The started worker takes the dead one's lease over at a higher epoch, and
    // that claim records the span no worker held it.
    await expect
      .poll(
        async () => {
          const evidence = await drillEvidence(round.id);
          return (
            evidence.captureEpoch > before.captureEpoch &&
            evidence.captureLapses.some(
              (lapse) => instantMs(lapse.to) > killedAt,
            )
          );
        },
        { timeout: 60_000, intervals: [1_000] },
      )
      .toBe(true);
    const after = await drillEvidence(round.id);
    const startedAt = (evidence: typeof before) =>
      evidence.segments.find((row) => row.id === speech.id)?.startedAt;
    expect({
      incidents: [during.incidents, after.incidents],
      returnedMs: after.returnedMs,
      clock: [startedAt(during), startedAt(after)],
      status: after.status,
      nobodyForfeited: nobodyForfeited(after.adjudications),
    }).toEqual({
      incidents: [0, 0],
      returnedMs: 0,
      clock: [startedAt(before), startedAt(before)],
      status: 'active',
      nobodyForfeited: true,
    });
  } finally {
    try {
      if (down) await controlLaunch('start-capture');
    } finally {
      await closeSettledLaunchContexts(accounts);
    }
  }
});
