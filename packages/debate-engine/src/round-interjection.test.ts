import { assertRejects } from '@daisy/errors/testing';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  roundAt as at,
  emptyCheckpoint,
  lifecycleIn,
} from './runtime.test-support';
import { normalizeRoundClock } from './round-clock-state';
import {
  teamActors,
  teamRules,
  teamSeatIds,
  teamSeats,
  teamWorld,
} from './team-round.test-support';
import { mediaGrants } from './media-grants';
import { interjectionDefaults } from '@daisy/protocol/interjection';

setupRitewayBun();

// The team Round: 1A (affirmative slot 0) speaks 10s–430s. Its offers open at
// 70s (60 s protected start) and close at 370s (60 s protected end).
const firstSpeech = 0;
const speaking = () => {
  const world = teamWorld();
  world.activate({ at: at(0), now: at(0) });
  world.tick(at(100_000));
  return world;
};
const offer = (
  world: ReturnType<typeof teamWorld>,
  actorId: string,
  ms: number,
) =>
  world.execute({
    command: { type: 'request_floor', sequence: firstSpeech, kind: 'poi' },
    actorId,
    now: at(ms),
  });

describe('points of information, as one interjection kind', () => {
  test('only a person on the other side offers, and only in unprotected time (INTX-13)', async () => {
    const world = teamWorld();
    world.activate({ at: at(0), now: at(0) });
    await assertRejects({
      given: 'an offer 30 s into the speech',
      should: 'refuse inside the protected start',
      actual: () => offer(world, teamActors.neg1, 40_000),
      code: 'CONFLICT',
    });
    await assertRejects({
      given: 'the speaker’s own partner offering',
      should: 'refuse: only the other side offers',
      actual: () => offer(world, teamActors.aff2, 100_000),
      code: 'CONFLICT',
    });
    await assertRejects({
      given: 'an offer once the final minute has begun',
      should: 'refuse inside the protected end',
      actual: () => {
        const late = speaking();
        late.tick(at(380_000));
        return offer(late, teamActors.neg1, 380_000);
      },
      code: 'CONFLICT',
    });
    const offered = offer(world, teamActors.neg1, 100_000);
    assert({
      given: 'the first negative offering in unprotected time',
      should: 'stand one offer with its instant',
      actual: offered.round?.checkpoint.interjection,
      expected: {
        phase: 'requested',
        requests: [
          {
            participant_id: teamSeatIds.neg1,
            kind: 'poi',
            requested_at: at(100_000),
          },
        ],
      },
    });
    await assertRejects({
      given: 'the same seat offering twice',
      should: 'refuse',
      actual: () => offer(world, teamActors.neg1, 101_000),
      code: 'CONFLICT',
    });
  });

  test('an offer lapses at its exact instant, and at the protected end (INTX-13)', () => {
    const world = speaking();
    offer(world, teamActors.neg1, 100_000);
    offer(world, teamActors.neg2, 105_000);
    const first = world.tick(at(110_500));
    assert({
      given: 'a tick just after the first offer’s 10 s lapse',
      should: 'sit the first offer down and keep the second',
      actual: first.round?.checkpoint.interjection,
      expected: {
        phase: 'requested',
        requests: [
          {
            participant_id: teamSeatIds.neg2,
            kind: 'poi',
            requested_at: at(105_000),
          },
        ],
      },
    });
    const late = speaking();
    offer(late, teamActors.neg1, 365_000);
    assert({
      given: 'an offer 5 s before the protected end, read later',
      should: 'lapse at the protected end, not after its own 10 s',
      actual: late.position(at(366_000)).interjection?.requests,
      expected: [
        {
          participantId: teamSeatIds.neg1,
          kind: 'poi',
          requestedAt: at(365_000),
          lapsesAt: at(370_000),
        },
      ],
    });
    assert({
      given: 'the position after the protected end',
      should: 'show nobody standing',
      actual: late.position(at(370_000)).interjection?.requests,
      expected: [],
    });
  });

  test('the speaker accepts one offer or declines all (INTX-14)', async () => {
    const world = speaking();
    offer(world, teamActors.neg1, 100_000);
    offer(world, teamActors.neg2, 101_000);
    await assertRejects({
      given: 'someone other than the speaker accepting',
      should: 'refuse',
      actual: () =>
        world.execute({
          command: {
            type: 'grant_floor',
            sequence: firstSpeech,
            requesterParticipantId: teamSeatIds.neg1,
          },
          actorId: teamActors.aff2,
          now: at(102_000),
        }),
      code: 'CONFLICT',
    });
    const accepted = world.execute({
      command: {
        type: 'grant_floor',
        sequence: firstSpeech,
        requesterParticipantId: teamSeatIds.neg2,
      },
      actorId: teamActors.aff1,
      now: at(102_000),
    });
    const segmentId = 'segment-1';
    assert({
      given: 'the speaker taking the second negative’s offer',
      should:
        'give that seat the point, sit the other down and open both microphones',
      actual: {
        point: accepted.round?.checkpoint.interjection,
        speaking: accepted.speakingChanges,
        clock: world.position(at(102_000)).openSegment?.remainingMs,
      },
      expected: {
        point: {
          phase: 'speaking',
          holder_participant_id: teamSeatIds.neg2,
          kind: 'poi',
          granted_at: at(102_000),
          queue: [],
        },
        speaking: [
          { kind: 'close', segmentId, at: at(102_000) },
          {
            kind: 'open',
            segmentId,
            at: at(102_000),
            participantIds: [teamSeatIds.aff1, teamSeatIds.neg2],
          },
        ],
        clock: 328_000,
      },
    });
    const declined = speaking();
    offer(declined, teamActors.neg1, 100_000);
    offer(declined, teamActors.neg2, 101_000);
    assert({
      given: 'the speaker declining',
      should: 'sit every offer down',
      actual: declined.execute({
        command: { type: 'decline_requests', sequence: firstSpeech },
        actorId: teamActors.aff1,
        now: at(102_000),
      }).round?.checkpoint.interjection,
      expected: { phase: 'none' },
    });
  });

  test('accepting a withdrawn or lapsed offer is refused (INTX-14)', async () => {
    const withdrawn = speaking();
    offer(withdrawn, teamActors.neg1, 100_000);
    withdrawn.execute({
      command: { type: 'withdraw_request', sequence: firstSpeech },
      actorId: teamActors.neg1,
      now: at(101_000),
    });
    const accept = (world: ReturnType<typeof teamWorld>, ms: number) => () =>
      world.execute({
        command: {
          type: 'grant_floor',
          sequence: firstSpeech,
          requesterParticipantId: teamSeatIds.neg1,
        },
        actorId: teamActors.aff1,
        now: at(ms),
      });
    await assertRejects({
      given: 'acceptance racing a withdrawal that landed first',
      should: 'refuse: the offer no longer stands',
      actual: accept(withdrawn, 101_500),
      code: 'CONFLICT',
    });
    const lapsed = speaking();
    offer(lapsed, teamActors.neg1, 100_000);
    await assertRejects({
      given:
        'acceptance arriving after the offer’s lapse, with no tick between',
      should: 'refuse: the clock sits the offer down first',
      actual: accept(lapsed, 110_000),
      code: 'CONFLICT',
    });
  });

  test('an accepted point returns the speech at exactly its limit, or sooner (INTX-15)', () => {
    const world = speaking();
    offer(world, teamActors.neg1, 100_000);
    world.execute({
      command: {
        type: 'grant_floor',
        sequence: firstSpeech,
        requesterParticipantId: teamSeatIds.neg1,
      },
      actorId: teamActors.aff1,
      now: at(101_000),
    });
    assert({
      given: 'the position during the point',
      should: 'count down the 15 s limit',
      actual: world.position(at(106_000)).interjection?.holder,
      expected: {
        participantId: teamSeatIds.neg1,
        kind: 'poi',
        endsAt: at(116_000),
        remainingMs: 10_000,
        clockStopped: false,
      },
    });
    const returned = world.tick(at(130_000));
    assert({
      given: 'a late tick after the limit',
      should: 'return the speech at the limit’s exact instant',
      actual: {
        point: returned.round?.checkpoint.interjection,
        speaking: returned.speakingChanges,
      },
      expected: {
        point: { phase: 'none' },
        speaking: [
          { kind: 'close', segmentId: 'segment-1', at: at(116_000) },
          {
            kind: 'open',
            segmentId: 'segment-1',
            at: at(116_000),
            participantIds: [teamSeatIds.aff1],
          },
        ],
      },
    });
    const resumed = speaking();
    offer(resumed, teamActors.neg1, 100_000);
    resumed.execute({
      command: {
        type: 'grant_floor',
        sequence: firstSpeech,
        requesterParticipantId: teamSeatIds.neg1,
      },
      actorId: teamActors.aff1,
      now: at(101_000),
    });
    assert({
      given: 'the speaker resuming 5 s in',
      should: 'end the point at once',
      actual: resumed.execute({
        command: { type: 'end_interjection', sequence: firstSpeech },
        actorId: teamActors.aff1,
        now: at(106_000),
      }).round?.checkpoint.interjection,
      expected: { phase: 'none' },
    });
  });

  test('a point survives nothing past its speech, nor a stale press (INTX-7)', async () => {
    const world = speaking();
    offer(world, teamActors.neg1, 100_000);
    world.tick(at(440_000)); // 1A has ended; 1N is live
    await assertRejects({
      given: 'acceptance meant for the 1A arriving in the 1N',
      should: 'refuse as stale',
      actual: () =>
        world.execute({
          command: {
            type: 'grant_floor',
            sequence: firstSpeech,
            requesterParticipantId: teamSeatIds.neg1,
          },
          actorId: teamActors.aff1,
          now: at(450_000),
        }),
      code: 'CONFLICT',
    });
    assert({
      given: 'the checkpoint after the speech closed',
      should: 'hold no point of information',
      actual: world.checkpoint().interjection,
      expected: { phase: 'none' },
    });
  });

  test('cross-examination takes no points of information', async () => {
    const world = teamWorld();
    world.activate({ at: at(0), now: at(0) });
    world.tick(at(950_000));
    await assertRejects({
      given: 'an offer during cross-examination',
      should: 'refuse with the interjection-policy invariant',
      actual: () =>
        world.execute({
          command: { type: 'request_floor', sequence: 2, kind: 'poi' },
          actorId: teamActors.neg1,
          now: at(950_000),
        }),
      code: 'INVARIANT',
      invariantId: 'round.interjection.requires-policy',
    });
  });

  test('no one offers to a bot speaker, and a bot never offers (INTX-17)', async () => {
    const botSpeaker = teamWorld({ bots: ['aff1'] });
    botSpeaker.activate({ at: at(0), now: at(0) });
    await assertRejects({
      given: 'an offer to a bot’s speech',
      should: 'refuse',
      actual: () => offer(botSpeaker, teamActors.neg1, 100_000),
      code: 'CONFLICT',
    });
    const botOpponent = teamWorld({ bots: ['neg1'] });
    botOpponent.activate({ at: at(0), now: at(0) });
    await assertRejects({
      given: 'a bot seat offering',
      should: 'refuse',
      actual: () => offer(botOpponent, teamActors.neg1, 100_000),
      code: 'CONFLICT',
    });
  });

  test('a holder who leaves gives the speech back, and an offerer who leaves sits down (INTX-12)', () => {
    const rules = teamRules({ outcome: { kind: 'ranking', of: 'sides' } });
    const world = teamWorld({ rules });
    world.activate({ at: at(0), now: at(0) });
    world.tick(at(100_000));
    offer(world, teamActors.neg1, 100_000);
    offer(world, teamActors.neg2, 100_500);
    world.execute({
      command: {
        type: 'grant_floor',
        sequence: firstSpeech,
        requesterParticipantId: teamSeatIds.neg1,
      },
      actorId: teamActors.aff1,
      now: at(101_000),
    });
    const left = world.execute({
      command: { type: 'leave' },
      actorId: teamActors.neg1,
      now: at(103_000),
    });
    assert({
      given: 'the holder leaving mid-point',
      should: 'end the point and leave the speaker alone on the floor',
      actual: {
        point: left.round?.checkpoint.interjection,
        speaking: left.speakingChanges?.at(-1),
      },
      expected: {
        point: { phase: 'none' },
        speaking: {
          kind: 'open',
          segmentId: 'segment-1',
          at: at(103_000),
          participantIds: [teamSeatIds.aff1],
        },
      },
    });
  });

  test('a speaker who leaves takes the offers down, and a listener who leaves splits no interval', async () => {
    const rules = teamRules({ outcome: { kind: 'ranking', of: 'sides' } });
    const world = teamWorld({ rules });
    world.activate({ at: at(0), now: at(0) });
    world.tick(at(100_000));
    offer(world, teamActors.neg1, 100_000);
    const listenerLeft = world.execute({
      command: { type: 'leave' },
      actorId: teamActors.aff2,
      now: at(100_500),
    });
    const speakerLeft = world.execute({
      command: { type: 'leave' },
      actorId: teamActors.aff1,
      now: at(101_000),
    });
    assert({
      given:
        'the speaker’s partner leaving, then the speaker, while the first negative offers',
      should:
        'record no speakers change for the partner, who was not speaking, and take the offer down with the speaker',
      actual: {
        listener: listenerLeft.speakingChanges ?? [],
        point: speakerLeft.round?.checkpoint.interjection,
      },
      expected: { listener: [], point: { phase: 'none' } },
    });
    await assertRejects({
      given: 'the second negative offering to the speaker who has left',
      should: 'refuse it: nobody can accept',
      actual: () => offer(world, teamActors.neg2, 102_000),
      code: 'CONFLICT',
    });
  });

  test('during a point both the speaker and the holder are granted a microphone', () => {
    const world = speaking();
    offer(world, teamActors.neg1, 100_000);
    world.execute({
      command: {
        type: 'grant_floor',
        sequence: firstSpeech,
        requesterParticipantId: teamSeatIds.neg1,
      },
      actorId: teamActors.aff1,
      now: at(101_000),
    });
    const microphone = (participantId: string, ms: number) =>
      mediaGrants({
        participants: teamSeats().map((seat) => ({ ...seat, eligible: true })),
        participantId,
        rules: teamRules(),
        position: world.position(at(ms)),
        now: at(ms),
        finalSegmentEndedAt: null,
        inPreRoundPrep: false,
      }).publish.includes('microphone');
    assert({
      given: 'the point being given, then after its limit',
      should: 'grant the holder a microphone only while it holds the point',
      actual: {
        during: [teamSeatIds.aff1, teamSeatIds.neg1, teamSeatIds.neg2].map(
          (id) => microphone(id, 105_000),
        ),
        after: microphone(teamSeatIds.neg1, 117_000),
      },
      expected: { during: [true, true, false], after: false },
    });
  });
});

/** The team Round with these interjection policies, and its cast to match. */
const policyWorld = (
  interjections: Parameters<typeof teamRules>[0] extends infer P
    ? P extends { readonly interjections?: infer I }
      ? NonNullable<I>
      : never
    : never,
  bench: { readonly judges?: 1 | 2; readonly moderator?: boolean } = {},
) => {
  const rules = teamRules({
    interjections,
    judges: bench.judges ?? 1,
    moderators: bench.moderator === true ? 1 : 0,
  });
  const world = teamWorld({ rules, bench });
  world.activate({ at: at(0), now: at(0) });
  return { world, rules };
};

const ask = (
  world: ReturnType<typeof teamWorld>,
  actorId: string,
  ms: number,
  kind: 'poi' | 'bench' | 'hand',
  sequence = firstSpeech,
) =>
  world.execute({
    command: { type: 'request_floor', sequence, kind },
    actorId,
    now: at(ms),
  });

describe('cooldowns (INTJ-8)', () => {
  test('a declined, withdrawn or lapsed request waits out its cooldown', async () => {
    const declined = speaking();
    offer(declined, teamActors.neg1, 100_000);
    declined.execute({
      command: { type: 'decline_requests', sequence: firstSpeech },
      actorId: teamActors.aff1,
      now: at(102_000),
    });
    await assertRejects({
      given:
        'the declined seat offering again 2 s later, inside its 5 s cooldown',
      should: 'refuse',
      actual: () => offer(declined, teamActors.neg1, 104_000),
      code: 'CONFLICT',
    });
    assert({
      given: 'the same seat at the cooldown’s end, and the position before it',
      should: 'take the offer, having shown the cooldown to every seat',
      actual: {
        shown: declined.position(at(103_000)).interjection?.cooldowns,
        taken: offer(declined, teamActors.neg1, 107_000).round?.checkpoint
          .interjection.phase,
      },
      expected: {
        shown: [
          { participantId: teamSeatIds.neg1, kind: 'poi', until: at(107_000) },
        ],
        taken: 'requested',
      },
    });
    const withdrawn = speaking();
    offer(withdrawn, teamActors.neg1, 100_000);
    withdrawn.execute({
      command: { type: 'withdraw_request', sequence: firstSpeech },
      actorId: teamActors.neg1,
      now: at(101_000),
    });
    await assertRejects({
      given: 'a seat offering again just after withdrawing',
      should: 'refuse inside its cooldown',
      actual: () => offer(withdrawn, teamActors.neg1, 105_999),
      code: 'CONFLICT',
    });
    const lapsed = speaking();
    offer(lapsed, teamActors.neg1, 100_000);
    await assertRejects({
      given: 'a seat offering again 4 s after its offer lapsed at 110 s',
      should: 'refuse: the cooldown runs from the lapse',
      actual: () => offer(lapsed, teamActors.neg1, 114_000),
      code: 'CONFLICT',
    });
    assert({
      given: 'the same seat at 115 s',
      should: 'take the offer',
      actual: offer(lapsed, teamActors.neg1, 115_000).round?.checkpoint
        .interjection.phase,
      expected: 'requested',
    });
  });

  test('a grant sits the others down with no cooldown, and a seat that leaves takes none', () => {
    const world = speaking();
    offer(world, teamActors.neg1, 100_000);
    offer(world, teamActors.neg2, 100_500);
    const granted = world.execute({
      command: {
        type: 'grant_floor',
        sequence: firstSpeech,
        requesterParticipantId: teamSeatIds.neg1,
      },
      actorId: teamActors.aff1,
      now: at(101_000),
    });
    assert({
      given: 'the speaker taking one of two offers',
      should: 'start no cooldown for the other',
      actual: granted.round?.checkpoint.request_cooldowns,
      expected: [],
    });
  });
});

describe('a bench granted at once, in order (INTJ-4)', () => {
  test('a clear floor is the judge’s at once; a second judge queues and takes it at the exact end', () => {
    const { world } = policyWorld([interjectionDefaults.bench], { judges: 2 });
    const asked = ask(world, teamActors.judge, 20_000, 'bench');
    const queued = ask(world, teamActors.judge2, 25_000, 'bench');
    const handed = world.tick(at(150_000));
    assert({
      given:
        'a judge asking 10 s into a speech, a second judge 5 s later, and a tick after the first’s 120 s',
      should:
        'grant the first at its own instant, queue the second, and hand it the floor at exactly 140 s, with nobody’s speaking record changed',
      actual: {
        asked: asked.round?.checkpoint.interjection,
        queue:
          queued.round?.checkpoint.interjection.phase === 'speaking'
            ? queued.round.checkpoint.interjection.queue
            : null,
        handed: handed.round?.checkpoint.interjection,
        record: [
          ...(asked.speakingChanges ?? []).filter(
            (change) => change.kind === 'close',
          ),
          ...(handed.speakingChanges ?? []),
        ],
      },
      expected: {
        asked: {
          phase: 'speaking',
          holder_participant_id: teamSeatIds.judge,
          kind: 'bench',
          granted_at: at(20_000),
          queue: [],
        },
        queue: [
          {
            participant_id: teamSeatIds.judge2,
            kind: 'bench',
            requested_at: at(25_000),
          },
        ],
        handed: {
          phase: 'speaking',
          holder_participant_id: teamSeatIds.judge2,
          kind: 'bench',
          granted_at: at(140_000),
          queue: [],
        },
        record: [],
      },
    });
    assert({
      given: 'the second judge saying Done',
      should: 'give the floor back to the speaker',
      actual: world.execute({
        command: { type: 'end_interjection', sequence: firstSpeech },
        actorId: teamActors.judge2,
        now: at(150_000),
      }).round?.checkpoint.interjection,
      expected: { phase: 'none' },
    });
  });

  test('a speaker’s point waits for a clear floor; the bench never does', async () => {
    const { world } = policyWorld([
      interjectionDefaults.poi,
      interjectionDefaults.bench,
    ]);
    world.tick(at(100_000));
    ask(world, teamActors.judge, 100_000, 'bench');
    await assertRejects({
      given: 'an opponent offering a point while the judge asks',
      should: 'refuse: only an auto-granted kind queues',
      actual: () => offer(world, teamActors.neg1, 101_000),
      code: 'CONFLICT',
    });
  });

  test('time alone moves the same checkpoint the same way, run twice', () => {
    const play = () => {
      const { world } = policyWorld([interjectionDefaults.bench], {
        judges: 2,
      });
      ask(world, teamActors.judge, 20_000, 'bench');
      ask(world, teamActors.judge2, 20_000, 'bench');
      return [world.tick(at(400_000)), world.checkpoint()];
    };
    assert({
      given: 'two judges asking at the same instant, played twice',
      should: 'project identically, the tie broken by seat order',
      actual: play(),
      expected: play(),
    });
  });
});

describe('a bench question that stops the clock (INTJ-5)', () => {
  const stopping = {
    ...interjectionDefaults.bench,
    clock: 'stops' as const,
    maxDurationMs: 60_000,
  };

  test('the speech’s clock holds while the judge asks, and moves its end by the time stopped', () => {
    const { world } = policyWorld([stopping]);
    world.tick(at(100_000));
    const asked = ask(world, teamActors.judge, 100_000, 'bench');
    const during = world.position(at(130_000));
    const ended = world.execute({
      command: { type: 'end_interjection', sequence: firstSpeech },
      actorId: teamActors.judge,
      now: at(140_000),
    });
    const after = world.position(at(140_000)).openSegment?.remainingMs;
    const closed = world.tick(at(500_000));
    assert({
      given:
        'a judge asking 90 s into the 420 s first speech and saying Done 40 s later',
      should:
        'reserve the maximum on the row, hold the speech at 330 s left, settle the row to 40 s and close the speech at 470 s',
      actual: {
        reserved: asked.segmentReturns,
        during: {
          remainingMs: during.openSegment?.remainingMs,
          stopped: during.interjection?.holder?.clockStopped,
        },
        settled: ended.segmentReturns,
        after,
        closedAt: closed.segmentCloses[0]?.endedAt,
      },
      expected: {
        reserved: [{ id: 'segment-1', returnedMs: 60_000 }],
        during: { remainingMs: 330_000, stopped: true },
        settled: [{ id: 'segment-1', returnedMs: 40_000 }],
        after: 330_000,
        closedAt: at(470_000),
      },
    });
  });

  test('the maximum caps every stop, and ending the speech returns no stopped time to prep', () => {
    const { world } = policyWorld([stopping]);
    world.tick(at(100_000));
    ask(world, teamActors.judge, 100_000, 'bench');
    const capped = world.tick(at(200_000));
    assert({
      given: 'a judge who never says Done',
      should: 'end at the 60 s maximum and settle the row to it',
      actual: {
        returns: capped.segmentReturns,
        interjection: capped.round?.checkpoint.interjection,
      },
      expected: {
        returns: [{ id: 'segment-1', returnedMs: 60_000 }],
        interjection: { phase: 'none' },
      },
    });
    const yielded = policyWorld([stopping]).world;
    yielded.tick(at(100_000));
    ask(yielded, teamActors.judge, 100_000, 'bench');
    const ended = yielded.execute({
      command: { type: 'yield', sequence: firstSpeech },
      actorId: teamActors.aff1,
      now: at(110_000),
    });
    assert({
      given: 'the speaker ending the speech 10 s into a stopped question',
      should:
        'return only what the speech was owed (330 s, capped at the 120 s budget), and settle the row to the 10 s stopped',
      actual: {
        prep: ended.round?.checkpoint.prep_consumed_ms.affirmative,
        returns: ended.segmentReturns,
      },
      expected: {
        prep: 0,
        returns: [{ id: 'segment-1', returnedMs: 10_000 }],
      },
    });
  });
});

describe('excluded speeches (INTJ-7)', () => {
  test('a speech the policy excludes takes no request of that kind', async () => {
    const { world } = policyWorld([
      { ...interjectionDefaults.poi, except: ['2N'] },
    ]);
    world.tick(at(1_600_000));
    await assertRejects({
      given: 'an offer during the excluded 2N',
      should: 'refuse with the interjection-policy invariant',
      actual: () => ask(world, teamActors.aff1, 1_600_000, 'poi', 4),
      code: 'INVARIANT',
      invariantId: 'round.interjection.requires-policy',
    });
  });
});

describe('a raised hand the moderator grants (INTJ-10)', () => {
  test('a seated judge raises a hand; only the moderator gives the floor, as a timed microphone', async () => {
    const { world, rules } = policyWorld([interjectionDefaults.hand], {
      moderator: true,
    });
    world.tick(at(50_000));
    const raised = ask(world, teamActors.judge, 50_000, 'hand');
    await assertRejects({
      given: 'the speaker trying to give the floor to a raised hand',
      should: 'refuse: the moderator answers hands',
      actual: () =>
        world.execute({
          command: {
            type: 'grant_floor',
            sequence: firstSpeech,
            requesterParticipantId: teamSeatIds.judge,
          },
          actorId: teamActors.aff1,
          now: at(51_000),
        }),
      code: 'CONFLICT',
    });
    const given = world.execute({
      command: {
        type: 'grant_floor',
        sequence: firstSpeech,
        requesterParticipantId: teamSeatIds.judge,
      },
      actorId: teamActors.moderator,
      now: at(55_000),
    });
    const grants = (ms: number) =>
      mediaGrants({
        participants: teamSeats([], { moderator: true }).map((seat) => ({
          ...seat,
          eligible: true,
        })),
        participantId: teamSeatIds.judge,
        rules,
        position: world.position(at(ms)),
        now: at(ms),
        finalSegmentEndedAt: null,
        inPreRoundPrep: false,
      });
    assert({
      given: 'a hand raised, then given the floor, then its 60 s passing',
      should:
        'stand the request, open the judge’s microphone unhidden while it holds the floor, and hide it again after',
      actual: {
        raised: raised.round?.checkpoint.interjection.phase,
        given: given.round?.checkpoint.interjection.phase,
        during: grants(60_000),
        after: grants(116_000),
      },
      expected: {
        raised: 'requested',
        given: 'speaking',
        during: {
          publish: ['camera', 'microphone'],
          subscribe: true,
          hidden: false,
          capture: false,
        },
        after: { publish: [], subscribe: true, hidden: true, capture: false },
      },
    });
  });

  test('a debater never raises a hand', async () => {
    const { world } = policyWorld([interjectionDefaults.hand], {
      moderator: true,
    });
    await assertRejects({
      given: 'a debater raising a hand',
      should: 'refuse: hands are seated judges’',
      actual: () => ask(world, teamActors.neg1, 50_000, 'hand'),
      code: 'CONFLICT',
    });
  });
});

describe('judges on camera in bench formats only (INTJ-9)', () => {
  const judgeGrantsIn = (
    rules: ReturnType<typeof teamRules>,
    holding: boolean,
  ) => {
    const world = teamWorld({ rules });
    world.activate({ at: at(0), now: at(0) });
    world.tick(at(100_000));
    if (holding) ask(world, teamActors.judge, 100_000, 'bench');
    return mediaGrants({
      participants: teamSeats().map((seat) => ({ ...seat, eligible: true })),
      participantId: teamSeatIds.judge,
      rules,
      position: world.position(at(101_000)),
      now: at(101_000),
      finalSegmentEndedAt: null,
      inPreRoundPrep: false,
    });
  };
  test('a bench judge is seen through the speech and heard only while asking', () => {
    const bench = teamRules({ interjections: [interjectionDefaults.bench] });
    assert({
      given:
        'a judge in a bench format, listening and then asking, and a judge where only points are taken',
      should:
        'show the bench judge, open its microphone only while it asks, and keep the other hidden',
      actual: [
        judgeGrantsIn(bench, false),
        judgeGrantsIn(bench, true),
        judgeGrantsIn(teamRules(), false),
      ].map((grants) => [grants.publish, grants.hidden]),
      expected: [
        [['camera'], false],
        [['camera', 'microphone'], false],
        [[], true],
      ],
    });
  });
});

describe('benches (INTJ-6)', () => {
  test('only another bench offers a point', async () => {
    const sides = [
      {
        key: 'affirmative',
        label: 'Government',
        short: 'Gov',
        bench: 'government',
      },
      {
        key: 'negative',
        label: 'Opposition',
        short: 'Opp',
        bench: 'opposition',
      },
    ];
    const rules = teamRules({
      sides,
      interjections: [{ ...interjectionDefaults.poi, from: 'other-bench' }],
    });
    const world = teamWorld({ rules });
    world.activate({ at: at(0), now: at(0) });
    await assertRejects({
      given: 'the speaker’s own bench offering',
      should: 'refuse',
      actual: () => offer(world, teamActors.aff2, 100_000),
      code: 'CONFLICT',
    });
    assert({
      given: 'the other bench offering',
      should: 'stand the offer',
      actual: offer(world, teamActors.neg1, 100_000).round?.checkpoint
        .interjection.phase,
      expected: 'requested',
    });
  });
});

describe('hydration refuses an interjection the rules cannot hold (INTJ-2)', () => {
  const speech = {
    id: 'segment-1',
    sequence: 0,
    type: 'speech' as const,
    rulesSegmentKey: '1A',
    startedAt: at(10_000),
    endedAt: null,
    durationMs: 420_000,
    returnedMs: 0,
  };
  const request = (participantId: string, kind: 'poi' | 'bench') => ({
    participant_id: participantId,
    kind,
    requested_at: at(100_000),
  });
  test('a queue under a speaker’s grant, a request in an excluded speech, and a standing auto request', async () => {
    for (const [given, rules, interjection] of [
      [
        'a point queued behind a point',
        teamRules(),
        {
          phase: 'speaking',
          holder_participant_id: teamSeatIds.neg1,
          kind: 'poi',
          granted_at: at(100_000),
          queue: [request(teamSeatIds.neg2, 'poi')],
        },
      ],
      [
        'a point standing in a speech its policy excludes',
        teamRules({
          interjections: [{ ...interjectionDefaults.poi, except: ['1A'] }],
        }),
        { phase: 'requested', requests: [request(teamSeatIds.neg1, 'poi')] },
      ],
      [
        'a bench question standing unanswered under auto grant',
        teamRules({ interjections: [interjectionDefaults.bench] }),
        { phase: 'requested', requests: [request(teamSeatIds.judge, 'bench')] },
      ],
    ] as const)
      await assertRejects({
        given,
        should: 'refuse it as the registered corruption',
        actual: async () =>
          normalizeRoundClock({
            round: lifecycleIn('active'),
            rules,
            segments: [speech],
            checkpoint: { ...emptyCheckpoint, interjection },
          }),
        code: 'INVARIANT',
        invariantId: 'round.live.open-segment-count',
      });
  });
});

describe('a stopped clock leaves the window open for the next asker (INTJ-4, INTJ-5)', () => {
  test('a second judge queues behind an early stopping question', () => {
    const { world } = policyWorld(
      [{ ...interjectionDefaults.bench, clock: 'stops' }],
      { judges: 2 },
    );
    ask(world, teamActors.judge, 20_000, 'bench');
    const queued = ask(world, teamActors.judge2, 25_000, 'bench');
    assert({
      given:
        'a judge’s 120 s stopping question 10 s into a speech, and a second judge asking 5 s later',
      should:
        'queue the second judge: the window counts the 5 s stopped, never the unspent reservation',
      actual: {
        queue:
          queued.round?.checkpoint.interjection.phase === 'speaking'
            ? queued.round.checkpoint.interjection.queue.map(
                (one) => one.participant_id,
              )
            : null,
        opensAt: world
          .position(at(25_000))
          .interjection?.windows.find((one) => one.kind === 'bench')?.opensAt,
      },
      expected: { queue: [teamSeatIds.judge2], opensAt: at(15_000) },
    });
  });
});

describe('bot interjections, only where Start round froze them on (BOTI-6)', () => {
  type WorldOptions = NonNullable<Parameters<typeof teamWorld>[0]>;
  /** The team Round's first speech under way, with these seats bots'. */
  const botWorld = (
    bots: NonNullable<WorldOptions['bots']>,
    botInterjections: boolean,
    rules = teamRules(),
    bench: NonNullable<WorldOptions['bench']> = {},
  ) => {
    const world = teamWorld({ rules, bots, bench, botInterjections });
    world.activate({ at: at(0), now: at(0) });
    world.tick(at(100_000));
    return world;
  };
  const grant = (
    world: ReturnType<typeof teamWorld>,
    actorId: string,
    requester: string,
    ms: number,
  ) =>
    world.execute({
      command: {
        type: 'grant_floor',
        sequence: firstSpeech,
        requesterParticipantId: requester,
      },
      actorId,
      now: at(ms),
    });

  test('off, every bot refusal stands word for word', async () => {
    await assertRejects({
      given:
        'a person offering to a bot’s speech in a Round whose bots do not interject',
      should: 'refuse: a bot speaker takes no points',
      actual: () => offer(botWorld(['aff1'], false), teamActors.neg1, 100_000),
      code: 'CONFLICT',
      message: 'A bot speaker takes no points of information',
    });
    await assertRejects({
      given: 'a bot debater offering in a Round whose bots do not interject',
      should: 'refuse: a bot does not ask',
      actual: () => offer(botWorld(['neg1'], false), teamActors.neg1, 100_000),
      code: 'CONFLICT',
      message: 'A bot does not ask for the floor',
    });
  });

  test('on, a bot debater offers a point like a person, holds it and ends it', async () => {
    const world = botWorld(['neg1'], true);
    const offered = offer(world, teamActors.neg1, 100_000);
    await assertRejects({
      given: 'the same bot offering again while its offer stands',
      should: 'refuse it as a person’s second offer is',
      actual: () => offer(world, teamActors.neg1, 101_000),
      code: 'CONFLICT',
      message: 'This seat is already asking',
    });
    const granted = grant(world, teamActors.aff1, teamSeatIds.neg1, 102_000);
    const ended = world.execute({
      command: { type: 'end_interjection', sequence: firstSpeech },
      actorId: teamActors.neg1,
      now: at(110_000),
    });
    assert({
      given:
        'a bot debater offering in unprotected time, the person speaking accepting, and the bot concluding',
      should: 'stand the offer, give the bot the floor and give it back',
      actual: {
        offered: offered.round?.checkpoint.interjection,
        granted: granted.round?.checkpoint.interjection.phase,
        ended: ended.round?.checkpoint.interjection,
      },
      expected: {
        offered: {
          phase: 'requested',
          requests: [
            {
              participant_id: teamSeatIds.neg1,
              kind: 'poi',
              requested_at: at(100_000),
            },
          ],
        },
        granted: 'speaking',
        ended: { phase: 'none' },
      },
    });
    await assertRejects({
      given: 'a bot debater offering inside the protected start',
      should: 'refuse it as a person’s is',
      actual: () => {
        const early = teamWorld({ bots: ['neg1'], botInterjections: true });
        early.activate({ at: at(0), now: at(0) });
        return offer(early, teamActors.neg1, 40_000);
      },
      code: 'CONFLICT',
      message: 'The protected start is still running',
    });
    await assertRejects({
      given: 'a bot on the speaker’s own side offering',
      should: 'refuse: only the other side offers',
      actual: () => offer(botWorld(['aff2'], true), teamActors.aff2, 100_000),
      code: 'CONFLICT',
      message: 'Only the other side offers a point of information',
    });
  });

  test('on, a person offers to a bot speaker, who accepts or declines', async () => {
    const accepting = botWorld(['aff1'], true);
    offer(accepting, teamActors.neg1, 100_000);
    const accepted = grant(
      accepting,
      teamActors.aff1,
      teamSeatIds.neg1,
      101_000,
    );
    const declining = botWorld(['aff1'], true);
    offer(declining, teamActors.neg1, 100_000);
    const declined = declining.execute({
      command: { type: 'decline_requests', sequence: firstSpeech },
      actorId: teamActors.aff1,
      now: at(101_000),
    });
    assert({
      given:
        'a person’s offer to a bot speaker, accepted in one Round and declined in another',
      should: 'give the person the floor, or sit them down for their cooldown',
      actual: {
        accepted: accepted.round?.checkpoint.interjection.phase,
        declined: declined.round?.checkpoint.interjection,
        cooldowns: declined.round?.checkpoint.request_cooldowns,
      },
      expected: {
        accepted: 'speaking',
        declined: { phase: 'none' },
        cooldowns: [
          {
            participant_id: teamSeatIds.neg1,
            kind: 'poi',
            until: at(106_000),
          },
        ],
      },
    });
    await assertRejects({
      given: 'a bot that is not the speaker accepting an offer',
      should: 'refuse: only the one who answers grants',
      actual: () => {
        const world = botWorld(['aff2'], true);
        offer(world, teamActors.neg1, 100_000);
        return grant(world, teamActors.aff2, teamSeatIds.neg1, 101_000);
      },
      code: 'CONFLICT',
      message: 'Only the one who answers this request grants it',
    });
  });

  test('on, a bot speaker who has left answers nothing', async () => {
    const world = botWorld(
      ['aff1'],
      true,
      teamRules({ outcome: { kind: 'ranking', of: 'sides' } }),
    );
    world.execute({
      command: { type: 'leave' },
      actorId: teamActors.aff1,
      now: at(100_000),
    });
    await assertRejects({
      given: 'an offer to a bot speaker who has left the Round',
      should: 'refuse it as an offer to an absent person is',
      actual: () => offer(world, teamActors.neg1, 101_000),
      code: 'CONFLICT',
      message: 'The speaker has left the Round',
    });
  });

  test('on, an AI judge never asks, for a bench question or a hand', async () => {
    const bench = botWorld(
      ['judge'],
      true,
      teamRules({ interjections: [interjectionDefaults.bench] }),
    );
    await assertRejects({
      given: 'an AI judge asking a bench question where bots interject',
      should: 'refuse: a bot does not ask',
      actual: () => ask(bench, teamActors.judge, 100_000, 'bench'),
      code: 'CONFLICT',
      message: 'A bot does not ask for the floor',
    });
    const hand = botWorld(
      ['judge'],
      true,
      teamRules({ interjections: [interjectionDefaults.hand], moderators: 1 }),
      { moderator: true },
    );
    await assertRejects({
      given: 'an AI judge raising a hand where bots interject',
      should: 'refuse: a bot does not ask',
      actual: () => ask(hand, teamActors.judge, 100_000, 'hand'),
      code: 'CONFLICT',
      message: 'A bot does not ask for the floor',
    });
  });

  test('on, a bot debater never raises a hand', async () => {
    const hand = botWorld(
      ['neg1'],
      true,
      teamRules({
        interjections: [interjectionDefaults.poi, interjectionDefaults.hand],
        moderators: 1,
      }),
      { moderator: true },
    );
    await assertRejects({
      given: 'a bot debater raising a hand where bots interject',
      should: 'refuse: hands are seated judges’',
      actual: () => ask(hand, teamActors.neg1, 100_000, 'hand'),
      code: 'CONFLICT',
      message: 'Only a seated judge asks',
    });
  });
});
