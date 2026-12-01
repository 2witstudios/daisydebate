import {
  affirmativeSide,
  judgeSeat,
  negativeSide,
  sideSeat,
} from '@daisy/protocol/seats';
import { requireTestServices } from '@daisy/config';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { withRoomRuntime } from './room-runtime.test-support';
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
    const first = await assembleJudgedRoom(f);
    const offered = (await f.operations.view(f.host, first.id)).aiJudgeSeating;
    let view = (
      await f.command(f.host, first, {
        type: 'assign-seat',
        actorId: judge.actorId,
        seat: judgeSeat(),
      })
    ).view;
    for (const caller of [f.host, f.guest])
      view = (await f.consent(caller, view, 'ready')).view;
    const { roundId } = await launchRuntimeRound(f, view);
    const rows =
      await f.sql`select kind,source->>'kind' as source,state->>'kind' as state from usage_reservations where round_id=${roundId}`;
    // The host is still in the launched Room, so the spent trial is read from
    // the same allowance quote every seat command rechecks.
    const after = await f.store.readOwnCasualJudgeAllowance(f.host);
    assert({
      given:
        'a free account with no bot in the Room, then the same account after its trial Round launched',
      should:
        'offer and reserve the free AI judge on the human debate, then quote it as used',
      actual: [
        offered,
        rows.map((r: { kind: string; source: string; state: string }) => [
          r.kind,
          r.source,
          r.state,
        ]),
        after,
      ],
      expected: [
        'free',
        [['casual_ai_judge', 'lifetime', 'reserved']],
        { kind: 'refuse', reason: 'free-limit-reached' },
      ],
    });
  });
});

test('Home reads the free trial’s standing per kind, from the same quotes (LAUNCH-14.4)', async () => {
  await withRoomRuntime(async (f) => {
    const premium = await f.store.readOwnTrialStanding(f.host);
    await f.sql`delete from account_entitlement_grants where user_id=${f.host.userId}`;
    const fresh = await f.store.readOwnTrialStanding(f.host);
    const judge = await f.aiJudge();
    const room = await assembleJudgedRoom(f);
    let view = (
      await f.command(f.host, room, {
        type: 'assign-seat',
        actorId: judge.actorId,
        seat: judgeSeat(),
      })
    ).view;
    for (const caller of [f.host, f.guest])
      view = (await f.consent(caller, view, 'ready')).view;
    await launchRuntimeRound(f, view);
    const spent = await f.store.readOwnTrialStanding(f.host);
    assert({
      given:
        'a Premium-beta host, the same host with no grant, and after their free AI judge launched',
      should:
        'read both kinds included, then both on the trial, then the judge used and the analysis still on the trial',
      actual: [premium, fresh, spent],
      expected: [
        { casualJudge: 'included', roundAnalysis: 'included' },
        { casualJudge: 'trial', roundAnalysis: 'trial' },
        { casualJudge: 'used', roundAnalysis: 'trial' },
      ],
    });
  });
});
