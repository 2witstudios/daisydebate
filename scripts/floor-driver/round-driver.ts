import { Room } from '@livekit/rtc-node';
import { createMediaService } from '@daisy/media';
import { roomViewSchema } from '@daisy/protocol/room-read';
import { roundViewSchema, type RoundView } from '@daisy/protocol/round-view';
import { sameSeat, sideSeat, type SideKey } from '@daisy/protocol/seats';
import { floorSelection } from './format';
import { newCommandId, type HttpSession } from './http-session';
import {
  heldBy,
  nextGrantDueAtMs,
  ownSeatOf,
  speakerOf,
  yieldOutcome,
} from './round-seats';
import type { DriverArgs, DriverTarget } from './target';

/**
 * One signed-in member and the Room placement they claim. The placement is
 * their team's, not the side they argue: Start round's coin may swap it
 * (ADR 0145), so a Round seat is always found by actor.
 */
type Seat = {
  readonly session: HttpSession;
  readonly placement: SideKey;
};
/** A member in one Round: who they are, so their own seat can be found. */
type Member = Seat & { readonly actorId: string };

const GRANT_TIMEOUT_MS = 15_000;
const EARLY_WATCH_MS = 250;
const OPEN_TIMEOUT_MS = 30_000;
/** A version raced by a tick is read again; past this, the 409 is a refusal. */
const VERSION_RETRIES = 5;
/**
 * How long a read, a press or a forfeit keeps trying through a saturated
 * lane's 503s. A browser never abandons its Round over a failed read, and a
 * Round the driver abandons, or cannot forfeit, is load no host would add.
 */
const PATIENCE_MS = 60_000;
const PATIENCE_PAUSE_MS = 2_000;
const patiently = async <T>(work: () => Promise<T>): Promise<T> => {
  const until = Date.now() + PATIENCE_MS;
  for (;;) {
    try {
      return await work();
    } catch (error) {
      if (Date.now() >= until) throw error;
      await Bun.sleep(PATIENCE_PAUSE_MS);
    }
  }
};
/** Each member's actor, once a Room has shown it, so a later attempt can settle. */
const knownActors = new Map<HttpSession, string>();

const okBody = (
  answer: { readonly status: number; readonly body: unknown },
  what: string,
  statuses: readonly number[] = [200],
) => {
  if (!statuses.includes(answer.status))
    throw new Error(
      `${what}: ${answer.status} ${JSON.stringify(answer.body)?.slice(0, 300)}`,
    );
  return answer.body;
};

/** A member leaves their seat in a Room, as a host whose start failed would. */
async function leaveSeat(seat: Seat, roomId: string) {
  for (let attempt = 0; attempt < VERSION_RETRIES; attempt += 1) {
    const read = await seat.session.request(
      'room.read',
      `/api/rooms/${roomId}`,
    );
    if (read.status !== 200) return;
    const { version } = roomViewSchema.parse(read.body);
    const left = await seat.session.request(
      'room.command',
      `/api/rooms/${roomId}/commands`,
      {
        json: {
          type: 'leave-seat',
          commandId: newCommandId(),
          expectedVersion: version,
        },
      },
    );
    if (left.status !== 409) return;
  }
}

/**
 * From a member's empty Room to a started Round, through the real commands.
 * A start that fails leaves both seats, so the pair's next Room can claim
 * them; a claim refused by a Room an earlier failure left assembling leaves
 * that one first.
 */
async function startRound(
  seats: readonly [Seat, Seat],
  input: { readonly countdownMs: number; readonly speeches: number },
) {
  const [host] = seats;
  const created = await host.session.request('room.create', '/api/rooms', {
    json: {
      commandId: newCommandId(),
      title: 'Floor load',
      resolution: { kind: 'custom', text: 'Cities should fund transit' },
      visibility: 'public',
      selection: floorSelection(input),
    },
  });
  const view = roomViewSchema.parse(
    (okBody(created, 'room.create', [201]) as { view: unknown }).view,
  );
  try {
    return await assembleRound(seats, view);
  } catch (error) {
    await Promise.all(
      seats.map((seat) => leaveSeat(seat, view.id).catch(() => null)),
    );
    throw error;
  }
}

async function assembleRound(
  seats: readonly [Seat, Seat],
  created: ReturnType<typeof roomViewSchema.parse>,
) {
  const [host] = seats;
  let room = created;
  const send = (seat: Seat, body: object) =>
    seat.session.request('room.command', `/api/rooms/${room.id}/commands`, {
      json: {
        ...body,
        commandId: newCommandId(),
        expectedVersion: room.version,
      },
    });
  const command = async (seat: Seat, body: object) => {
    let answer = await send(seat, body);
    const held = answer.status === 409 ? heldBy(answer.body) : null;
    const actorId = knownActors.get(seat.session);
    if (held?.kind === 'room' && held.roomId !== room.id) {
      await leaveSeat(seat, held.roomId);
      answer = await send(seat, body);
    } else if (held?.kind === 'round' && actorId) {
      await settle({ ...seat, actorId }, held.roundId).catch(() => null);
      answer = await send(seat, body);
    }
    room = roomViewSchema.parse(
      (okBody(answer, 'room.command') as { view: unknown }).view,
    );
  };
  for (const seat of seats)
    await command(seat, {
      type: 'claim-seat',
      seat: sideSeat(seat.placement),
    });
  const members: Member[] = [];
  for (const seat of seats) {
    const own = roomViewSchema.parse(
      okBody(
        await seat.session.request('room.read', `/api/rooms/${room.id}`),
        'room.read',
      ),
    );
    room = own;
    const participant = own.participants.find(
      (entry) =>
        sameSeat(entry.seat, sideSeat(seat.placement)) &&
        'consentVersion' in entry,
    );
    if (!participant || !('consentVersion' in participant))
      throw new Error('Own consent missing');
    members.push({ ...seat, actorId: participant.actorId });
    knownActors.set(seat.session, participant.actorId);
    await command(seat, {
      type: 'ready',
      expectedConsentVersion: participant.consentVersion,
    });
  }
  await command(host, { type: 'start-round' });
  if (!room.roundRef) throw new Error('Round was not admitted');
  return { roundId: room.roundRef.id, members: members as [Member, Member] };
}

const readView = (session: HttpSession, roundId: string) =>
  patiently(async () => {
    const answer = await session.request(
      'round.view',
      `/api/rounds/${roundId}`,
    );
    return {
      view: roundViewSchema.parse(okBody(answer, 'round.view')),
      serverNowMs: answer.serverNowMs,
    };
  });
/** How far the server's clock is ahead of this process's; the tightest of three. */
const serverOffset = async (session: HttpSession, roundId: string) => {
  let best = { roundTripMs: Infinity, offsetMs: 0 };
  for (let sample = 0; sample < 3; sample += 1) {
    const sentAt = Date.now();
    const { serverNowMs } = await readView(session, roundId);
    const receivedAt = Date.now();
    if (serverNowMs !== null && receivedAt - sentAt < best.roundTripMs)
      best = {
        roundTripMs: receivedAt - sentAt,
        offsetMs: serverNowMs - (sentAt + receivedAt) / 2,
      };
  }
  return best.offsetMs;
};
const openSpeech = (view: RoundView) => {
  const last = view.segments.at(-1);
  return view.status === 'active' &&
    last?.endedAt === null &&
    last.type === 'speech'
    ? last
    : null;
};
const waitForOpenSpeech = async (session: HttpSession, roundId: string) => {
  const until = Date.now() + OPEN_TIMEOUT_MS;
  while (Date.now() < until) {
    const { view } = await readView(session, roundId);
    if (view.status !== 'active' && view.status !== 'opening') return view;
    if (openSpeech(view)) return view;
    await Bun.sleep(100);
  }
  throw new Error('No speech opened');
};
/** A real LiveKit participant: it holds a seat and the grant under measure. */
async function joinSeat(seat: Seat, roundId: string, target: DriverTarget) {
  const admission = okBody(
    await seat.session.request(
      'media.session',
      `/api/rounds/${roundId}/media/session`,
      { json: {} },
    ),
    'media.session',
  ) as { identity: string; token: string; url: string };
  const room = new Room();
  await room.connect(target.seatUrl ?? admission.url, admission.token, {
    autoSubscribe: true,
    dynacast: false,
  });
  const claims = JSON.parse(
    Buffer.from(admission.token.split('.')[1]!, 'base64url').toString(),
  ) as { video: { room: string } };
  return {
    identity: admission.identity,
    roomName: claims.video.room,
    close: () => room.disconnect(),
  };
}

/**
 * One Round, its speeches ended by yields, each boundary measured from the
 * committed instant to LiveKit first showing the next speaker's grant. `live`
 * seats read as a browser does: on each view and at each boundary. `held` seats
 * never read media, so only the recovery tick or capture can move the floor.
 */
export async function driveRound(input: {
  readonly seats: readonly [Seat, Seat];
  readonly target: DriverTarget;
  readonly args: DriverArgs;
  readonly speeches: number;
  /** A browser holds the seats: admit, read and check in nothing here. */
  readonly seatsHeldElsewhere?: {
    readonly open: (roundId: string) => Promise<{
      readonly identities: Readonly<Record<SideKey, string>>;
      readonly roomName: string;
      readonly close: () => Promise<void>;
    }>;
  };
  /**
   * Told when the Round's first speech opens and when it leaves play; the
   * Round measures nothing until `measureFrom` resolves (FAST-8).
   */
  readonly live?: {
    readonly opened: () => void;
    readonly closed: () => void;
    readonly measureFrom: () => Promise<void>;
  };
  readonly shouldStop: () => boolean;
  readonly deadline: (ms: number) => void;
  readonly miss: () => void;
}): Promise<string | null> {
  const { seats, target, args } = input;
  const liveKit = createMediaService({ config: target.liveKit });
  // A start that fails is this Round's failure, returned so the pair's loop
  // tries again; a thrown one would end the pair and N with it.
  let started: Awaited<ReturnType<typeof startRound>>;
  try {
    started = await startRound(seats, {
      countdownMs: args.countdownMs,
      speeches: input.speeches,
    });
  } catch (error) {
    return error instanceof Error ? error.message : 'Round start failed';
  }
  const { roundId, members } = started;
  const [first, second] = members;
  const browserless = !input.seatsHeldElsewhere;
  type Joined = Awaited<ReturnType<typeof joinSeat>>;
  type Held = Awaited<
    ReturnType<NonNullable<typeof input.seatsHeldElsewhere>['open']>
  >;
  let held: Held | null = null;
  const joined: Joined[] = [];
  // The browser child keys its identities by the placement it was handed.
  const identityOf = (member: Member) =>
    held
      ? held.identities[member.placement]
      : joined[members.indexOf(member)]!.identity;
  const checkedIn = new Set<string>();
  const checkIn = async (segmentId: string) => {
    if (!browserless || checkedIn.has(segmentId)) return;
    checkedIn.add(segmentId);
    await Promise.all(
      seats.map((seat) =>
        seat.session.request(
          'attendance.check-in',
          `/api/rounds/${roundId}/check-in`,
          { json: { version: 1, commandId: newCommandId(), segmentId } },
        ),
      ),
    );
  };
  // Never awaited by the Round's own step, as a browser's read is not, and a
  // transport failure is only a read that did not arrive.
  const read = () =>
    browserless && args.profile === 'live'
      ? Promise.all(
          seats.map((seat) =>
            seat.session
              .request(
                'media.reconcile',
                `/api/rounds/${roundId}/media/reconcile`,
                { json: {} },
              )
              .catch(() => null),
          ),
        )
      : Promise.resolve([]);
  let failure: string | null = null;
  let wasLive = false;
  try {
    if (input.seatsHeldElsewhere)
      held = await input.seatsHeldElsewhere.open(roundId);
    else {
      joined.push(await patiently(() => joinSeat(first, roundId, target)));
      joined.push(await patiently(() => joinSeat(second, roundId, target)));
    }
    const roomName = held ? held.roomName : joined[0]!.roomName;
    const offsetMs = await serverOffset(first.session, roundId);
    let view = await waitForOpenSpeech(first.session, roundId);
    const opening = openSpeech(view);
    if (opening && input.live) {
      wasLive = true;
      input.live.opened();
      // Checked in before the wait, as a seated browser is on arrival.
      await checkIn(opening.id);
      await input.live.measureFrom();
      view = (await readView(first.session, roundId)).view;
    }
    let raced = 0;
    while (!input.shouldStop()) {
      const speech = openSpeech(view);
      // Unasked (its last speech breaks out below), a Round that leaves play
      // inside the window is a failure, not a quiet drop in N.
      if (!speech) throw new Error('Round left play inside the window');
      const speaking = speakerOf(view, speech.sequence, members);
      if (!speaking) throw new Error('Open speech has no seat');
      const speaker = speaking.member;
      const next = members.find((member) => member !== speaker)!;
      const lastSpeech = speech.sequence + 1 >= input.speeches;
      await checkIn(speech.id);
      void read();
      await Bun.sleep(args.holdMs);
      const yielded = await speaker.session.request(
        'round.command',
        `/api/rounds/${roundId}/commands`,
        {
          json: {
            version: 1,
            commandId: newCommandId(),
            expectedVersion: (await readView(speaker.session, roundId)).view
              .version,
            // The speech this yield ends: a late press never ends the next one.
            command: {
              type: 'yield',
              sequence: speech.sequence,
              participantId: speaking.participantId,
            },
          },
        },
      );
      let after: RoundView | null = null;
      if (
        (yielded.status === 409 || yielded.status >= 500) &&
        raced < VERSION_RETRIES
      ) {
        const reread = (await readView(first.session, roundId)).view;
        // A refused answer can follow a press the session replayed and the
        // server committed. Ended and still the latest: measure from this read.
        // Ended with the next speech open: that boundary passed unwatched, so it
        // is let pass, never read as a late grant.
        const outcome =
          yielded.status >= 500
            ? yieldOutcome(reread, speech.sequence)
            : 'press-again';
        if (outcome === 'landed') after = reread;
        else {
          // A tick moved the version under this read, or the lane refused it
          // before it was written: press again on the open speech.
          if (outcome === 'press-again') raced += 1;
          view = await waitForOpenSpeech(first.session, roundId);
          continue;
        }
      }
      raced = 0;
      after ??= roundViewSchema.parse(
        (okBody(yielded, 'round.command') as { view: unknown }).view,
      );
      if (lastSpeech) break;
      // The engine's own due, by the server's clock: the next microphone opens
      // one lead before the next clock starts, not when it starts.
      const dueAtServer = nextGrantDueAtMs(after);
      if (dueAtServer === null) throw new Error('Speech end missing');
      const dueAt = dueAtServer - offsetMs;
      void read();
      const atBoundary = setTimeout(
        () => {
          void Promise.all([
            readView(next.session, roundId).catch(() => null),
            read(),
          ]).catch(() => null);
        },
        Math.max(0, dueAt - Date.now()),
      );
      const wanted = identityOf(next);
      // Polled from just before the due, so a countdown of fifty Rounds does
      // not load the host it measures; a grant already there reads as early.
      await Bun.sleep(Math.max(0, dueAt - EARLY_WATCH_MS - Date.now()));
      const until = Math.max(Date.now(), dueAt) + GRANT_TIMEOUT_MS;
      let grantedAt: number | null = null;
      while (Date.now() < until) {
        const peers = await liveKit
          .publicationPermissions(roomName)
          .catch(() => []);
        if (
          peers
            .find((peer) => peer.identity === wanted)
            ?.grants.publish.includes('microphone')
        ) {
          grantedAt = Date.now();
          break;
        }
        await Bun.sleep(args.pollMs);
      }
      clearTimeout(atBoundary);
      if (grantedAt === null) input.miss();
      else input.deadline(Math.round(grantedAt - dueAt));
      view = await waitForOpenSpeech(first.session, roundId);
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : 'Round failed';
  } finally {
    if (wasLive) input.live?.closed();
    await patiently(() => settle(first, roundId)).catch(() => null);
    await settle(second, roundId).catch(() => null);
    await Promise.all(joined.map((seat) => seat.close()));
    await held?.close();
  }
  return failure;
}
/** Leaves no live Round behind: a stopped run forfeits the member's own seat. */
async function settle({ session, actorId }: Member, roundId: string) {
  for (let attempt = 0; attempt < VERSION_RETRIES; attempt += 1) {
    const { view } = await readView(session, roundId);
    if (view.status !== 'active' && view.status !== 'opening') return;
    const own = ownSeatOf(view, actorId);
    if (!own) throw new Error('Own seat missing');
    const answer = await session.request(
      'round.command',
      `/api/rounds/${roundId}/commands`,
      {
        json: {
          version: 1,
          commandId: newCommandId(),
          expectedVersion: view.version,
          command: { type: 'forfeit', participantId: own.id },
        },
      },
    );
    if (answer.status !== 409) return;
  }
}
