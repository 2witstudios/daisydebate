import { instantMs } from '@daisy/clock';
import { assertRejects } from '@daisy/errors/testing';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  MEDIA_RECONCILE_LEASE_MS,
  reconcileClaim,
  reconcileCompletion,
  reconcileLive,
  requireMutationAdmissible,
  requireReconcileLease,
} from './media-reconcile-store';

setupRitewayBun();

const nowMs = instantMs('2026-10-22T12:00:00.000Z');

const now = new Date(nowMs);
const at = (ms: number) => new Date(nowMs + ms);
const idle = {
  reconcileOwner: null,
  reconcileLeaseUntil: null,
  reconcileStartedAt: null,
  reconcileEpoch: 3,
  reconcileRequestVersion: 7,
  unsafeAt: null,
  floorRequestedAt: null,
};

test("a reconcile holds the session only while its owner's lease is unexpired", () => {
  assert({
    given: 'no owner, a live lease, a lease ending now and one already past',
    should: 'hold only for the live lease, so an aborted run blocks nothing',
    actual: [
      reconcileLive(idle, now),
      reconcileLive(
        { reconcileOwner: 'worker', reconcileLeaseUntil: at(1) },
        now,
      ),
      reconcileLive(
        { reconcileOwner: 'worker', reconcileLeaseUntil: now },
        now,
      ),
      reconcileLive(
        { reconcileOwner: 'stale', reconcileLeaseUntil: at(-1) },
        now,
      ),
    ],
    expected: [false, true, false, false],
  });
});

test('a reconcile claim waits for a live owner and the minimum interval', () => {
  assert({
    given: 'a live lease, a run started 500ms ago, and one started 501ms ago',
    should:
      'wait for the lease, wait one clock tick past the interval, then claim',
    actual: [
      reconcileClaim(
        { ...idle, reconcileOwner: 'other', reconcileLeaseUntil: at(10) },
        now,
        false,
      ),
      reconcileClaim({ ...idle, reconcileStartedAt: at(-500) }, now, false),
      reconcileClaim({ ...idle, reconcileStartedAt: at(-501) }, now, false)
        .kind,
    ],
    expected: [
      { kind: 'wait', reason: 'lease', retryAt: at(10).toISOString() },
      { kind: 'wait', reason: 'interval', retryAt: at(1).toISOString() },
      'claim',
    ],
  });
});

test('a floor request no pass has started since skips the minimum interval, never the lease', () => {
  const recent = { ...idle, reconcileStartedAt: at(-100) };
  assert({
    given:
      'a pass 100 ms ago, with a floor request after it, at its start, and before it',
    should:
      'claim for a request at or after that start, else wait the interval',
    actual: [
      reconcileClaim({ ...recent, floorRequestedAt: at(-50) }, now, false).kind,
      reconcileClaim({ ...recent, floorRequestedAt: at(-100) }, now, false)
        .kind,
      reconcileClaim({ ...recent, floorRequestedAt: at(-200) }, now, false),
    ],
    expected: [
      'claim',
      'claim',
      { kind: 'wait', reason: 'interval', retryAt: at(401).toISOString() },
    ],
  });
  assert({
    given: 'a floor request while another owner holds a live lease',
    should: 'still wait for the lease',
    actual: reconcileClaim(
      {
        ...recent,
        floorRequestedAt: at(-50),
        reconcileOwner: 'other',
        reconcileLeaseUntil: at(10),
      },
      now,
      false,
    ),
    expected: { kind: 'wait', reason: 'lease', retryAt: at(10).toISOString() },
  });
});

test('a claim takes the next epoch, a fresh lease and marks unresolved work unsafe', () => {
  const expired = {
    ...idle,
    reconcileOwner: 'stale',
    reconcileLeaseUntil: now,
  };
  assert({
    given: 'an expired owner with and without outstanding vendor mutations',
    should:
      'advance the epoch, run the requested version and set unsafe only for outstanding work',
    actual: [
      reconcileClaim(expired, now, false),
      reconcileClaim(expired, now, true),
      reconcileClaim({ ...idle, unsafeAt: at(-9) }, now, false),
    ].map((claim) => (claim.kind === 'claim' ? claim : null)),
    expected: [
      {
        kind: 'claim',
        epoch: 4,
        leaseUntil: at(MEDIA_RECONCILE_LEASE_MS),
        runningVersion: 7,
        unsafeAt: null,
      },
      {
        kind: 'claim',
        epoch: 4,
        leaseUntil: at(MEDIA_RECONCILE_LEASE_MS),
        runningVersion: 7,
        unsafeAt: now,
      },
      {
        kind: 'claim',
        epoch: 4,
        leaseUntil: at(MEDIA_RECONCILE_LEASE_MS),
        runningVersion: 7,
        unsafeAt: at(-9),
      },
    ],
  });
});

test('only the current owner, epoch and live lease may act', async () => {
  const session = {
    reconcileOwner: 'worker',
    reconcileEpoch: 4,
    reconcileLeaseUntil: at(1),
  };
  const fence = { sessionId: 'session', owner: 'worker', epoch: 4 };
  assert({
    given: 'the owner fence inside its lease',
    should: 'admit the work',
    actual: requireReconcileLease(session, fence, now),
    expected: undefined,
  });
  for (const [label, changed, when] of [
    ['another owner', { ...fence, owner: 'other' }, now],
    ['an older epoch', { ...fence, epoch: 3 }, now],
    ['an expired lease', fence, at(1)],
  ] as const)
    await assertRejects({
      given: label,
      should: 'refuse the stale reconciler',
      actual: () => requireReconcileLease(session, changed, when),
      code: 'CONFLICT',
    });
  await assertRejects({
    given: 'a session without any lease',
    should: 'refuse the reconciler',
    actual: () =>
      requireReconcileLease(
        { ...session, reconcileLeaseUntil: null },
        fence,
        now,
      ),
    code: 'CONFLICT',
  });
});

test('unresolved vendor state admits only teardown mutations', async () => {
  assert({
    given: 'a clean session, and an unsafe or pending one asked to delete',
    should: 'admit every mutation that cannot widen access',
    actual: [
      requireMutationAdmissible({ unsafeAt: null }, 0, 'create'),
      requireMutationAdmissible({ unsafeAt: now }, 0, 'delete'),
      requireMutationAdmissible({ unsafeAt: null }, 1, 'delete'),
    ],
    expected: [undefined, undefined, undefined],
  });
  for (const [unsafeAt, outstanding, kind] of [
    [now, 0, 'create'],
    [null, 2, 'permissions'],
  ] as const)
    await assertRejects({
      given: `an unresolved session asked to ${kind}`,
      should: 'refuse until recovery resolves',
      actual: () => requireMutationAdmissible({ unsafeAt }, outstanding, kind),
      code: 'CONFLICT',
    });
});

test('completion releases the lease and ends a session only on its fate', () => {
  const session = {
    reconcileRunningVersion: 7,
    endedAt: null,
    deletionRequestedAt: null,
    unsafeAt: at(-5),
    reconcileLastPassClean: true,
  };
  const released = {
    reconcileOwner: null,
    reconcileLeaseUntil: null,
    reconcileCompletedAt: now,
    reconcileServedVersion: 7,
    reconcileLastPassClean: true,
  };
  assert({
    given:
      'a live room kept, a terminal room kept, a terminal room ended, an already-ended session and a live clean recovery',
    should:
      'serve the version, request deletion when terminal, clear unsafe or end only on a settled fate, and end a live unsafe episode with its deletion request (ISSUE-465)',
    actual: [
      reconcileCompletion(session, now, {
        terminal: false,
        unresolved: false,
        fate: { kind: 'keep' },
        clean: true,
      }),
      reconcileCompletion(session, now, {
        terminal: true,
        unresolved: false,
        fate: { kind: 'keep' },
        clean: true,
      }),
      reconcileCompletion(session, now, {
        terminal: true,
        unresolved: false,
        fate: { kind: 'end' },
        clean: true,
      }),
      reconcileCompletion(
        { ...session, endedAt: at(-2), deletionRequestedAt: at(-3) },
        now,
        {
          terminal: true,
          unresolved: false,
          fate: { kind: 'end' },
          clean: true,
        },
      ),
      reconcileCompletion({ ...session, deletionRequestedAt: at(-5) }, now, {
        terminal: false,
        unresolved: false,
        fate: { kind: 'clear' },
        clean: true,
      }),
    ],
    expected: [
      { fields: released, result: { safe: false, ended: false } },
      {
        fields: { ...released, deletionRequestedAt: now },
        result: { safe: false, ended: false },
      },
      {
        fields: {
          ...released,
          unsafeAt: null,
          endedAt: now,
          deletionRequestedAt: now,
        },
        result: { safe: true, ended: true },
      },
      {
        fields: {
          ...released,
          unsafeAt: null,
          endedAt: at(-2),
          deletionRequestedAt: at(-3),
        },
        result: { safe: true, ended: true },
      },
      {
        fields: { ...released, unsafeAt: null, deletionRequestedAt: null },
        result: { safe: true, ended: false },
      },
    ],
  });
});

test('a never-unsafe session is safe only without unresolved mutations', () => {
  const session = {
    reconcileRunningVersion: 1,
    endedAt: null,
    deletionRequestedAt: null,
    unsafeAt: null,
    reconcileLastPassClean: true,
  };
  assert({
    given: 'a never-unsafe live session with and without a pending mutation',
    should: 'report safe only when nothing is unresolved',
    actual: [false, true].map(
      (unresolved) =>
        reconcileCompletion(session, now, {
          terminal: false,
          unresolved,
          fate: { kind: 'keep' },
          clean: true,
        }).result,
    ),
    expected: [
      { safe: true, ended: false },
      { safe: false, ended: false },
    ],
  });
});

test('a completion records whether the pass finished its work', () => {
  const session = {
    reconcileRunningVersion: 1,
    endedAt: null,
    deletionRequestedAt: null,
    unsafeAt: null,
    reconcileLastPassClean: true,
  };
  const outcome = {
    terminal: false,
    unresolved: false,
    fate: { kind: 'keep' } as const,
  };
  assert({
    given: 'a pass that did not finish, then one that did',
    should: 'record each on the session for the recovery tick to read',
    actual: [false, true].map(
      (clean) =>
        reconcileCompletion(session, new Date(0), { ...outcome, clean }).fields
          .reconcileLastPassClean,
    ),
    expected: [false, true],
  });
});

test('a pass that did not finish its work leaves the floor unserved, so its retry is not held by the interval (FAST-5)', () => {
  const session = {
    reconcileRunningVersion: 4,
    endedAt: null,
    deletionRequestedAt: null,
    unsafeAt: null,
    reconcileLastPassClean: true,
  };
  const finish = (clean: boolean, lastPassClean = true) =>
    reconcileCompletion(
      { ...session, reconcileLastPassClean: lastPassClean },
      now,
      {
        terminal: false,
        unresolved: false,
        fate: { kind: 'keep' },
        clean,
      },
    ).fields;
  assert({
    given:
      'a pass that finished clean, one that failed after a clean one, and one that failed after a failure',
    should:
      'stamp the floor request only on the first failure, so repeated failures keep the 500 ms pace',
    actual: [
      'floorRequestedAt' in finish(true),
      finish(false).floorRequestedAt,
      'floorRequestedAt' in finish(false, false),
    ],
    expected: [false, now, false],
  });
  assert({
    given:
      'a claim 100 ms after that unclean pass, which itself started 200 ms ago',
    should: 'claim at once rather than wait out the 500 ms minimum',
    actual: reconcileClaim(
      {
        ...idle,
        reconcileStartedAt: at(-200),
        floorRequestedAt: at(-100),
      },
      now,
      false,
    ).kind,
    expected: 'claim',
  });
});
