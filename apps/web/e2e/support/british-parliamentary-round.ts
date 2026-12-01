import type { BrowserContext } from '@playwright/test';
import {
  fourTeams,
  judgeSeat,
  sameSeat,
  sideSeat,
  type SeatRef,
} from '@daisy/protocol/seats';
import { isNamedSeat } from '@daisy/protocol/round-view';
import { expect } from './fixtures';
import {
  createRoom,
  postRoundCommand,
  readBallotRound,
  roomCommand,
  seatAndReady,
  startAdmittedRound,
} from './human-ballot-round';

type Member = { readonly context: BrowserContext; readonly username: string };

/** Daisy's casual British Parliamentary template, as it ships (INTJ-13). */
const britishParliamentary = {
  kind: 'catalog',
  formatId: 'british-parliamentary',
  formatVersion: 1,
  presetVersion: 1,
  competitionType: 'casual',
} as const;

/**
 * The template's seats in the order a journey's members take them: each
 * team's two debaters in the format's team order (Opening Government,
 * Opening Opposition, Closing Government, Closing Opposition), then the judge.
 */
export const britishParliamentarySeats: readonly SeatRef[] = [
  ...fourTeams.flatMap((team) => [
    sideSeat(team.key, 0),
    sideSeat(team.key, 1),
  ]),
  judgeSeat(),
];

/**
 * A live British Parliamentary Round with one member in each of
 * `britishParliamentarySeats`. The Room keeps the template's points of
 * information (asked from the other bench, answered by the speaker) and
 * shortens only the waits a journey cannot spend: no countdown, and points
 * open 10 s into a speech instead of 60 s.
 */
export async function createBritishParliamentaryRound(
  members: readonly Member[],
) {
  if (members.length !== britishParliamentarySeats.length)
    throw new Error('A British Parliamentary proof needs one member per seat');
  const host = members[0]!;
  const created = await createRoom(host, britishParliamentary);
  const room = await roomCommand(host.context.request, created, {
    type: 'update-config',
    config: {
      ...created.config,
      speechTiming: { ...created.config.speechTiming, countdownMs: 0 },
      interjections: created.config.interjections.map((setting) =>
        setting.kind === 'poi' && setting.enabled
          ? { ...setting, protectedStartMs: 10_000 }
          : setting,
      ),
    },
  });
  const seated = await seatAndReady(
    room,
    members.map((member, index) => ({
      member,
      seat: britishParliamentarySeats[index]!,
    })),
  );
  return startAdmittedRound(host, seated);
}

/**
 * Each speech ended by its own speaker as it opens, so the debate is over and
 * no live Round is left behind: a four-team Round has no forfeit to settle
 * it, and leaving only marks a seat absent (TAB-6.8).
 */
export async function endEverySpeech(
  members: readonly Member[],
  roundId: string,
) {
  const { rules } = await readBallotRound(members[0]!.context.request, roundId);
  for (const [sequence, segment] of rules.segments.entries()) {
    if (segment.speak.rights !== 'one')
      throw new Error('Every British Parliamentary speech has one speaker');
    const scheduled = segment.speak.seat;
    const speaker =
      members[
        britishParliamentarySeats.findIndex((seat) => sameSeat(seat, scheduled))
      ]!;
    // The next speech opens on a maintenance tick that moves the version on.
    await expect(async () => {
      const view = await readBallotRound(speaker.context.request, roundId);
      const open = view.segments.find((one) => one.endedAt === null);
      expect(open?.sequence).toBe(sequence);
      const seat = view.participants
        .filter(isNamedSeat)
        .find((one) => sameSeat(one.seat, scheduled))!;
      const ended = await postRoundCommand(
        speaker.context.request,
        roundId,
        view.version,
        { type: 'yield', participantId: seat.id, sequence },
      );
      expect(ended.status()).toBe(200);
    }).toPass({ timeout: 30_000 });
  }
}
