import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  cleanupBounds,
  cleanupStep,
  type CleanupState,
} from './billing-cleanup';
import { at, initial, job } from './billing-cleanup.test-support';
setupRitewayBun();

test('the step a closure cleanup is on (LAUNCH-15.3)', () => {
  const scanning = initial();
  if (scanning.kind !== 'scanning') throw Error('fixture');
  const deleting: CleanupState = {
    version: 3,
    kind: 'deleting',
    jobId: job,
    retryAt: at(1),
    claim: null,
  };
  const identity: CleanupState = {
    ...scanning,
    turn: 'observations',
    invoiceDebt: { kind: 'owed', ids: ['in_owed'], next: 'identity' },
  };
  assert({
    given:
      'a job never claimed, each scan lane, an invoice identity owed and the delete',
    should: 'name the step it is on',
    actual: [
      cleanupStep(null),
      ...(['purchases', 'subscriptions', 'invoices', 'refunds'] as const).map(
        (turn) => cleanupStep({ ...scanning, turn }),
      ),
      cleanupStep(identity),
      cleanupStep(deleting),
    ],
    expected: [
      'purchases',
      'purchases',
      'subscriptions',
      'invoices',
      'refunds',
      'invoice-identity',
      'customer-delete',
    ],
  });
  assert({
    given: 'an acknowledged cleanup',
    should: 'name no step: nothing is owed',
    actual: cleanupStep({
      kind: 'acknowledged',
      outcome: 'vendor-deleted',
      jobId: job,
      checkedAt: at(2),
      nextAt: at(3),
    }),
    expected: null,
  });
});

test('the overdue bound sits above the privacy jobs retry ceiling', () => {
  assert({
    given: 'the one hour ceiling on a privacy job retry',
    should: 'alert only after more than one ceiling without finishing',
    actual: cleanupBounds.overdueMs > 3_600_000,
    expected: true,
  });
});
