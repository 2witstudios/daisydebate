import { FLOOR_GOVERNANCE_LAPSE_MS } from '@daisy/protocol/floor-guard';
import { roundIncidentPolicy } from '@daisy/protocol/round-incident-policy';
import type { Browser } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { createRoomLaunchAccounts } from './support/room-launch-accounts';
import {
  createHumanBallotRound,
  readBallotRound,
} from './support/human-ballot-round';
import {
  actualSpeech,
  enterSpeech,
  healthyAttendance,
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
  return { accounts, host, round, speech, opponent };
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
