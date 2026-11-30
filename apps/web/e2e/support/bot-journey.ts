import { aiCast } from './ai-cast';
import type { Browser } from '@playwright/test';
import {
  affirmativeSide,
  judgeSeat,
  negativeSide,
  sameSeat,
  sideOfSeat,
  sideSeat,
  twoSideKeys,
  type SeatRef,
} from '@daisy/protocol/seats';
import { judgingStages } from '@daisy/protocol/round-judging-attempt';
import { winningSideOf } from '@daisy/protocol/round-outcome';
import { CAPTURE_COVERAGE_TOLERANCE } from '@daisy/protocol/capture-timing';
import { expect, openPage } from './fixtures';
import { origin } from './accounts';
import { createRoomLaunchAccounts } from './room-launch-accounts';
import {
  assignSeat,
  claimSeat,
  createFoundationRoom,
  readBallotRound,
  readyOwnSeat,
  startAdmittedRound,
} from './human-ballot-round';
import { humanRoundSelection } from './human-round-selection';
import { checkIn, openSpeech, yieldSpeech } from './human-judged-journey';
import {
  expectHistoryTranscript,
  expectLiveTranscript,
} from './transcript-proof';
import { botSpeechEvidence } from './bot-speech-evidence';

/**
 * The bot's constructive: the shortest legal speech, unless a local proof asks
 * for a full one (`E2E_BOT_SPEECH_MS=240000`, Freestyle's constructive length).
 * The bot holds the floor until its clock ends.
 */
const BOT_SPEECH_MS = Number(process.env.E2E_BOT_SPEECH_MS ?? 60_000);
if (
  !Number.isSafeInteger(BOT_SPEECH_MS) ||
  BOT_SPEECH_MS < 60_000 ||
  BOT_SPEECH_MS > 600_000
)
  throw new Error('E2E_BOT_SPEECH_MS must be a legal speech length');
/** How long the human holds the floor, once capture hears them. */
const HUMAN_SPEECH_MS = 3_000;
/**
 * The latest the human's capture may start in their speech: 3 s, a second
 * inside the join tolerance (`CAPTURE_COVERAGE_TOLERANCE.joinMs`, 4 s). A
 * start past the tolerance leaves the opening unheard and the panel rules the
 * transcript incomplete, so a slower Round start fails here, by name, while it
 * is still a second short of that (ISSUE-1566). FAST-11's fix took Round start
 * back to its pre-#937 cost: capture began 1.6–2.1 s in (DEC-549).
 */
const HUMAN_CAPTURE_START_MS = CAPTURE_COVERAGE_TOLERANCE.joinMs - 1_000;

/**
 * Waits until the capture worker reports it hears the human's microphone: its
 * heard report, live during the speech (DEC-226). Observations are written
 * only as clips are cut, at a pause, the clip bound or the stream's end, and
 * a fake microphone's beep never pauses, so none exists yet (ISSUE-1566).
 */
async function humanCaptureLive(roundId: string) {
  await expect(async () => {
    const { heard } = await botSpeechEvidence(roundId);
    if (!heard.some((row) => sameSeat(row.seat, sideSeat(affirmativeSide))))
      throw new Error('Capture does not hear the human yet');
  }).toPass({ timeout: 30_000 });
}

/**
 * Where the human's capture began in their speech, from its start: its first
 * transcript observation, as `media.capture.sealed` reports `captureStartMs`.
 * Readable once the speech's clips are cut, that is after the yield.
 */
async function humanCaptureStart(roundId: string, segment: string) {
  let start = Number.NaN;
  await expect(async () => {
    const { captures } = await botSpeechEvidence(roundId);
    const capture = captures.find(
      (row) =>
        sameSeat(row.seat, sideSeat(affirmativeSide)) &&
        row.segment === segment,
    );
    if (capture === undefined)
      throw new Error('The human’s speech has no observation yet');
    start = capture.captureStartMs;
  }).toPass({ timeout: 30_000 });
  return start;
}

/**
 * One human affirmative against a stored bot negative, judged by a stored
 * AI judge, through the production worker path and the configured provider.
 * No fixture clock, maintenance callback, seeded run, transcript or ballot.
 */
export async function proveHumanBotJourney(browser: Browser) {
  const accounts = await createRoomLaunchAccounts(browser, 1, {
    botDebates: true,
  });
  try {
    const host = accounts.members[0]!;
    const catalog = await host.context.request.get('/api/rooms/catalog');
    expect(catalog.status()).toBe(200);
    const { debater, aiJudge } = aiCast(await catalog.json());
    let room = await createFoundationRoom(host, (choice) => {
      const selection = humanRoundSelection(choice, 1);
      return {
        ...selection,
        config: {
          ...selection.config,
          speechTiming: {
            ...selection.config.speechTiming,
            segmentDurationOverrides: { NC: BOT_SPEECH_MS },
          },
        },
      };
    });
    room = await claimSeat(host, room, sideSeat(affirmativeSide));
    room = await assignSeat(host, room, {
      actorId: debater.actorId,
      seat: sideSeat(negativeSide),
    });
    room = await assignSeat(host, room, {
      actorId: aiJudge.actorId,
      seat: judgeSeat(),
    });
    room = await readyOwnSeat(host, room, sideSeat(affirmativeSide));
    let view = await startAdmittedRound(host, room);
    // The human is in the Round room with a real (fake-device) microphone for
    // the whole Round, as in play: the capture worker hears their speech, and
    // the room is never left to the hidden worker alone.
    await host.context.grantPermissions(['camera', 'microphone'], { origin });
    const stage = await openPage(host.context, 'human in the bot Round room');
    let transcriptDoorbells = 0;
    stage.on('websocket', (socket) =>
      socket.on('framereceived', (frame) => {
        try {
          const message = JSON.parse(String(frame.payload));
          if (
            message.type === 'event' &&
            message.payload?.kind === 'round.transcript-changed'
          )
            transcriptDoorbells++;
        } catch {
          /* Non-JSON transport frames carry no application doorbell. */
        }
      }),
    );
    await stage.goto(`/rounds/${view.id}/room`);
    await expect(
      stage.getByRole('status').filter({ hasText: /^Connected$/ }),
    ).toBeVisible();
    const first = await openSpeech(host.context.request, view, 0);
    await checkIn(host, first.view, first.open.id);
    // The hold starts only once the capture hears the human, so a slow start
    // can never leave the whole speech unheard before the yield.
    await humanCaptureLive(view.id);
    await stage.waitForTimeout(HUMAN_SPEECH_MS);
    view = await yieldSpeech(host, first.view, affirmativeSide);
    // The yield ends the speech's clips, so its first observation is stored.
    expect(
      await humanCaptureStart(view.id, first.open.rulesSegmentKey),
      'the human’s capture started within 3 s of their speech, a second inside the join tolerance',
    ).toBeLessThanOrEqual(HUMAN_CAPTURE_START_MS);
    const bot = await openSpeech(host.context.request, view, 1);
    expect(bot.open.durationMs).toBe(BOT_SPEECH_MS);
    await expectLiveTranscript(stage, view.id);
    expect(transcriptDoorbells).toBeGreaterThan(0);
    await expect(async () => {
      const round = await readBallotRound(host.context.request, view.id);
      expect(round.status).toBe('completed');
      expect(twoSideKeys, `panel ruling ${round.panelRuling}`).toContain(
        winningSideOf(round.outcome),
      );
    }).toPass({ timeout: BOT_SPEECH_MS + 240_000 });
    const { runs, lines } = await botSpeechEvidence(view.id);
    const received = (seat: SeatRef, kind: string) =>
      runs.filter(
        (run) =>
          sameSeat(run.seat, seat) &&
          run.kind === kind &&
          run.outcome === 'received' &&
          run.requests > 0,
      );
    expect(received(sideSeat(negativeSide), 'speech').length).toBeGreaterThan(
      0,
    );
    expect(
      received(sideSeat(negativeSide), 'speech').every(
        (run) => run.outputTokens > 0,
      ),
    ).toBe(true);
    expect(received(sideSeat(negativeSide), 'tts').length).toBeGreaterThan(0);
    expect(
      received(sideSeat(negativeSide), 'tts').every(
        (run) => run.characters > 0,
      ),
    ).toBe(true);
    // Every voiced phrase that played became one whole authored line, character
    // for character. The speech ends at its last whole phrase that fits before
    // the segment end, so at most the phrases voiced ahead of it (two, the
    // speaker's VOICED_AHEAD) were never said (ADR 0122). Phrases are voiced
    // ahead concurrently, so the runs are matched as a set, not in order.
    const voiced = received(sideSeat(negativeSide), 'tts').map(
      (run) => run.characters,
    );
    const spoken = lines
      .filter((line) => sameSeat(line.seat, sideSeat(negativeSide)))
      .map((line) => ({ ...line }));
    expect(spoken.length).toBeGreaterThan(0);
    expect(spoken.every((line) => line.complete && !line.interrupted)).toBe(
      true,
    );
    const unmatched = [...voiced];
    for (const line of spoken) {
      const at = unmatched.indexOf(line.characters);
      expect(at, `line of ${line.characters} characters was voiced`).not.toBe(
        -1,
      );
      unmatched.splice(at, 1);
    }
    expect(unmatched.length).toBeLessThanOrEqual(2);
    // Those unsaid are the last voiced: no phrase in the middle was dropped.
    const byLength = (a: number, b: number) => a - b;
    expect(
      voiced.slice(voiced.length - unmatched.length).sort(byLength),
    ).toEqual([...unmatched].sort(byLength));
    // Coherency judging buys one call per stage (ADR 0125).
    expect(received(judgeSeat(), 'judging')).toHaveLength(judgingStages.length);
    expect(
      runs.filter((run) => sideOfSeat(run.seat) === affirmativeSide),
    ).toEqual([]);
    const receipt = await openPage(host.context, 'human/bot receipt');
    await receipt.goto(`/rounds/${view.id}`);
    await expect(
      receipt.getByText(/^Result · (Affirmative|Negative) won$/),
    ).toBeVisible();
    await expectHistoryTranscript(receipt, host.username, view.id);
  } finally {
    await accounts.closeContexts();
  }
}
