import type { Browser, Page } from '@playwright/test';
import { STUB_POINT_QUESTION, STUB_POINT_REPLY } from '@daisy/ai-voice/testing';
import {
  affirmativeSide,
  negativeSide,
  sameSeat,
  sideSeat,
  type SeatRef,
} from '@daisy/protocol/seats';
import { isNamedSeat, type RoundView } from '@daisy/protocol/round-view';
import { roundTranscriptReadSchema } from '@daisy/protocol/round-transcript';
import { THANKS } from '../../src/features/round-bots/model/point-line';
import { aiCast } from './ai-cast';
import { origin } from './accounts';
import { botSpeechEvidence } from './bot-speech-evidence';
import { expect, openPage } from './fixtures';
import {
  assignSeat,
  claimSeat,
  createFoundationRoom,
  openSequence,
  readBallotRound,
  readyOwnSeat,
  startAdmittedRound,
} from './human-ballot-round';
import { checkIn, openSpeech, yieldSpeech } from './human-judged-journey';
import { botPointsChoice, humanRoundSelection } from './human-round-selection';
import { createRoomLaunchAccounts } from './room-launch-accounts';
import { closeSettledLaunchContexts } from './room-launch-settled';
import { forfeitOwnSeat } from './settle-left-round';
import { MEDIA_POLL, expectConnected, readMediaState } from './round-media';

/** A bot opponent's later instant falls at most 32 s into the human's speech. */
const OFFER_WAIT_MS = 45_000;

const seatId = (view: RoundView, seat: SeatRef) =>
  view.participants.filter(isNamedSeat).find((p) => sameSeat(p.seat, seat))!.id;

/** One seat's lines in one speech, in transcript order. */
async function linesOf(
  page: Page,
  roundId: string,
  segmentId: string,
  participantId: string,
) {
  const response = await page.request.get(`/api/rounds/${roundId}/transcript`);
  expect(response.status()).toBe(200);
  return roundTranscriptReadSchema
    .parse(await response.json())
    .utterances.filter(
      (line) =>
        line.segmentId === segmentId &&
        line.roundParticipantId === participantId,
    )
    .sort((a, b) => a.sequence - b.sequence)
    .map((line) => line.text);
}

/** A bot seat's interjection commands in one speech, in the order applied. */
async function pressesOf(roundId: string, seat: SeatRef, segment: string) {
  const { presses } = await botSpeechEvidence(roundId);
  return presses
    .filter((press) => sameSeat(press.seat, seat) && press.segment === segment)
    .map((press) => press.type);
}

/**
 * Points of information with a bot, end to end through the production bot
 * worker and the OpenRouter stub (BOTI-3, BOTI-4, ADR 0950). One human
 * Affirmative against a stored bot Negative, in a Round whose start froze
 * bot interjections on for the host. In the human's speech the bot offers at
 * one of its seeded instants with its question already voiced, is accepted,
 * asks and ends its own point. In the bot's speech the human offers, the bot
 * accepts at its sentence boundary, the human holds the floor and is heard,
 * and when the point ends the bot replies (or says "Thank you.") and its
 * speech resumes. No fixture clock, seeded run, transcript or command.
 */
export async function proveBotPointsJourney(browser: Browser) {
  const accounts = await createRoomLaunchAccounts(browser, 1, {
    botInterjections: true,
  });
  try {
    const host = accounts.members[0]!;
    const request = host.context.request;
    const catalog = await request.get('/api/rooms/catalog');
    expect(catalog.status()).toBe(200);
    const { debater } = aiCast(await catalog.json());
    let room = await createFoundationRoom(host, () =>
      humanRoundSelection(botPointsChoice, 0),
    );
    room = await claimSeat(host, room, sideSeat(affirmativeSide));
    room = await assignSeat(host, room, {
      actorId: debater.actorId,
      seat: sideSeat(negativeSide),
    });
    room = await readyOwnSeat(host, room, sideSeat(affirmativeSide));
    const started = await startAdmittedRound(host, room);
    const human = seatId(started, sideSeat(affirmativeSide));
    const bot = seatId(started, sideSeat(negativeSide));
    const interjection = async () =>
      (await readBallotRound(request, started.id)).checkpoint?.interjection;
    const phase = async () => (await interjection())?.phase;
    await host.context.grantPermissions(['camera', 'microphone'], { origin });
    const stage = await openPage(
      host.context,
      'human taking points with a bot',
    );
    await stage.goto(`/rounds/${started.id}/room`);
    await expectConnected(stage);

    // The human's speech: the bot offers at a seeded instant, question ready.
    const first = await openSpeech(request, started, 0);
    await checkIn(host, first.view, first.open.id);
    const accept = stage.getByRole('button', { name: /^Accept / });
    await expect(accept).toBeVisible({ timeout: OFFER_WAIT_MS });
    expect(await interjection()).toMatchObject({
      phase: 'requested',
      requests: [{ participant_id: bot, kind: 'poi' }],
    });
    // Its question was voiced in the speech, before it holds any floor (BOTI-4).
    await expect(async () => {
      const { runs } = await botSpeechEvidence(started.id);
      expect(
        runs.filter(
          (run) =>
            sameSeat(run.seat, sideSeat(negativeSide)) &&
            run.kind === 'tts' &&
            run.segment === 'AC' &&
            run.outcome === 'received',
        ),
        'the bot voiced its question in the human’s speech',
      ).not.toHaveLength(0);
    }).toPass({ timeout: 10_000 });
    await accept.click();
    await expect.poll(phase, { timeout: 10_000 }).toBe('speaking');
    expect(await interjection()).toMatchObject({
      phase: 'speaking',
      holder_participant_id: bot,
    });
    // It asks at once, then ends its own point: nobody presses Resume speech.
    await expect
      .poll(() => linesOf(stage, started.id, first.open.id, bot), {
        timeout: 15_000,
      })
      .toEqual([STUB_POINT_QUESTION]);
    await expect.poll(phase, { timeout: 20_000 }).toBe('none');
    expect(await pressesOf(started.id, sideSeat(negativeSide), 'AC')).toEqual([
      'request_floor',
      'end_interjection',
    ]);

    // The bot's speech: the human offers once it is speaking.
    await expect(async () => {
      const view = await readBallotRound(request, started.id);
      if (openSequence(view) !== 0) return;
      await yieldSpeech(host, view, affirmativeSide);
    }).toPass({ timeout: 15_000 });
    const second = await openSpeech(request, started, 1);
    const said = () => linesOf(stage, started.id, second.open.id, bot);
    await expect
      .poll(async () => (await said()).length, { timeout: 30_000 })
      .toBeGreaterThan(0);
    const offer = stage.getByRole('button', { name: 'Offer POI', exact: true });
    await expect(offer).toBeEnabled();
    await offer.click();
    // It accepts at the end of the sentence it is saying (BOTI-2).
    await expect.poll(phase, { timeout: 20_000 }).toBe('speaking');
    expect(await interjection()).toMatchObject({
      phase: 'speaking',
      holder_participant_id: human,
    });
    await expect(
      stage.getByText('Your point of information', { exact: true }),
    ).toBeVisible();
    // The human holds the floor and is heard: their microphone is live and
    // the capture worker records them in the bot's speech.
    await expect
      .poll(
        async () => (await readMediaState(host, started.id)).grants.publish,
        MEDIA_POLL,
      )
      .toContain('microphone');
    // The bot never ends a point early: it runs to its 10 s maximum.
    await expect.poll(phase, { timeout: 30_000 }).toBe('none');
    await expect(async () => {
      const { captures } = await botSpeechEvidence(started.id);
      expect(
        captures.some(
          (capture) =>
            sameSeat(capture.seat, sideSeat(affirmativeSide)) &&
            capture.segment === 'NC',
        ),
        'the human was captured holding the point',
      ).toBe(true);
    }).toPass({ timeout: 30_000 });
    // The point over, the bot says its prepared reply (BOTI-3), never the
    // "Thank you." stand-in: the fixture provider answers at once, so a
    // stand-in here means the reply missed its deadline. Then the speech
    // resumes.
    await expect(async () => {
      const lines = await said();
      expect(lines, 'the stand-in is not said').not.toContain(THANKS);
      const reply = lines.indexOf(STUB_POINT_REPLY);
      expect(reply, `a reply among ${JSON.stringify(lines)}`).toBeGreaterThan(
        0,
      );
      expect(
        lines.slice(reply + 1).filter((line) => line !== STUB_POINT_REPLY),
        'the speech resumed after the reply',
      ).not.toHaveLength(0);
    }).toPass({ timeout: 30_000 });
    expect(await pressesOf(started.id, sideSeat(negativeSide), 'NC')).toEqual([
      'grant_floor',
    ]);
    // Proved: the human forfeits the rest, unless the speech already ran out.
    await forfeitOwnSeat(request, started.id, (seat) =>
      sameSeat(seat.seat, sideSeat(affirmativeSide)),
    );
  } finally {
    await closeSettledLaunchContexts(accounts);
  }
}
