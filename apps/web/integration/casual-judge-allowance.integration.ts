import {
  affirmativeSide,
  judgeSeat,
  negativeSide,
  sideSeat,
} from '@daisy/protocol/seats';
import { requireTestServices } from '@daisy/config';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { withRoomRuntime } from './room-runtime.test-support';
import { assertRejects } from '@daisy/errors/testing';
import { botAdmissionForTests } from './bot-admission.test-support';
import { launchRuntimeRound } from './round-runtime.test-support';
import {
  assembleJudgedRoom,
  frozenBotJudgeRound,
} from './round-judging.test-support';
setupRitewayBun();
requireTestServices(process.env);

test('a human-only casual Round reserves its included judge without bot capacity', async () => {
  await withRoomRuntime(async (f) => {
    const { roundId } = await frozenBotJudgeRound(f, true);
    const rows =
      await f.sql`select kind,source->>'kind' as source,state->>'kind' as state from usage_reservations where round_id=${roundId}`;
    assert({
      given:
        'a real human-versus-human casual Room with an assigned Premium-beta AI judge, launched without a bot busy cap',
      should:
        'reserve the judge once in the shared ledger before any model dispatch',
      actual: rows.map((r: { kind: string; source: string; state: string }) => [
        r.kind,
        r.source,
        r.state,
      ]),
      expected: [['casual_ai_judge', 'beta', 'reserved']],
    });
  });
});

test('the first free bot debate includes its optional judge through actual Room creation and launch', async () => {
  await withRoomRuntime(async (f) => {
    await f.sql`delete from account_entitlement_grants where user_id=${f.host.userId}`;
    const bot = await f.bot(),
      judge = await f.aiJudge();
    const catalog = await f.operations.catalog(f.host);
    let view = (
      await f.create({
        selection: {
          ...f.foundationSelection,
          definition: {
            ...f.foundationSelection.definition,
            seats: { ...f.foundationSelection.definition.seats, judges: 1 },
          },
        },
        cast: [
          { actorId: bot.actorId, seat: sideSeat(negativeSide) },
          { actorId: judge.actorId, seat: judgeSeat() },
        ],
      })
    ).view;
    const offered = view.aiJudgeSeating;
    view = (
      await f.command(f.host, view, {
        type: 'claim-seat',
        seat: sideSeat(affirmativeSide),
      })
    ).view;
    view = (await f.consent(f.host, view, 'ready')).view;
    const { roundId } = await launchRuntimeRound(f, view);
    const rows =
      await f.sql`select kind, source, state from usage_reservations where round_id=${roundId} order by kind`;
    assert({
      given:
        'an admitted member with no Premium grant choosing the first bot debate plus judge',
      should:
        'offer the free judge in the Room, admit both atomically on launch, and spend neither at claim time',
      actual: [
        catalog.botDebateAiJudge,
        offered,
        rows.map((row: { kind: string; source: unknown; state: unknown }) => [
          row.kind,
          row.source,
          row.state,
        ]),
        (await f.operations.catalog(f.host)).botDebateAiJudge,
      ],
      expected: [
        // The catalog counts only included AI judging, never the trial.
        false,
        'free',
        [
          ['ai_round', { kind: 'lifetime' }, { kind: 'reserved' }],
          ['casual_ai_judge', { kind: 'lifetime' }, { kind: 'reserved' }],
        ],
        false,
      ],
    });
  }, botAdmissionForTests);
});

test('the free AI judge is the trial on a human debate, once (DEC-515)', async () => {
  await withRoomRuntime(async (f) => {
    await f.sql`delete from account_entitlement_grants where user_id=${f.host.userId}`;
    const judge = await f.aiJudge();
    const seatJudge = (room: Awaited<ReturnType<typeof assembleJudgedRoom>>) =>
      f.command(f.host, room, {
        type: 'assign-seat',
        actorId: judge.actorId,
        seat: judgeSeat(),
      });
    const first = await assembleJudgedRoom(f);
    const offered = (await f.operations.view(f.host, first.id)).aiJudgeSeating;
    let view = (await seatJudge(first)).view;
    for (const caller of [f.host, f.guest])
      view = (await f.consent(caller, view, 'ready')).view;
    const { roundId } = await launchRuntimeRound(f, view);
    const rows =
      await f.sql`select kind,source->>'kind' as source,state->>'kind' as state from usage_reservations where round_id=${roundId}`;
    const second = await assembleJudgedRoom(f);
    const before = await f.snapshot(second.id);
    await assertRejects({
      given: 'the same free host seating the AI judge on a second human debate',
      should: 'refuse it: the free AI-judged Round is used',
      code: 'CONFLICT',
      actual: () => seatJudge(second),
    });
    assert({
      given:
        'a free account with no bot in the Room, then the same account after its trial Round launched',
      should:
        'offer and reserve the free AI judge on the first human debate, then offer Premium and leave the second Room unchanged',
      actual: [
        offered,
        rows.map((r: { kind: string; source: string; state: string }) => [
          r.kind,
          r.source,
          r.state,
        ]),
        (await f.operations.view(f.host, second.id)).aiJudgeSeating,
        await f.snapshot(second.id),
      ],
      expected: [
        'free',
        [['casual_ai_judge', 'lifetime', 'reserved']],
        'premium',
        before,
      ],
    });
  });
});
