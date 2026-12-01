import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { quietBusinessOverview } from '@daisy/protocol/business-overview-testing';
import { api, now, signed } from './router.test-support';

setupRitewayBun();

const read = (days: string) =>
  signed({
    method: 'GET',
    path: '/operator/v1/business-overview',
    query: [['days', days]],
  });

/** The API over a store that records each overview read it is asked for. */
const recording = () => {
  const seen: unknown[] = [];
  const { handle } = api(
    {},
    {
      readBusinessOverview: async (input) => {
        seen.push(input);
        return quietBusinessOverview;
      },
    },
  );
  return { handle, seen };
};

describe('the operator business overview (docs/operations/business-overview.md)', () => {
  test('reads the chosen window at the API clock', async () => {
    const { handle, seen } = recording();
    const response = await handle(read('28'));
    assert({
      given: 'a signed read of the 28-day overview',
      should:
        "read that window ending now, in the deployment's billing mode, and answer the aggregates",
      actual: [response.status, await response.json(), seen],
      expected: [
        200,
        quietBusinessOverview,
        [{ now: new Date(now).toISOString(), days: 28, billingMode: 'test' }],
      ],
    });
  });

  test('refuses a window outside the closed list', async () => {
    const { handle, seen } = recording();
    const response = await handle(read('29'));
    assert({
      given: 'a signed read asking for 29 days',
      should: 'refuse it before any database read',
      actual: [response.status, seen],
      expected: [400, []],
    });
  });

  test('refuses an unsigned read', async () => {
    const { handle, seen } = recording();
    const response = await handle(
      new Request(
        'http://[fdaa::1]:8081/operator/v1/business-overview?days=28',
      ),
    );
    assert({
      given: 'a read with no signature',
      should: 'refuse it as unauthenticated and read nothing',
      actual: [response.status, seen],
      expected: [401, []],
    });
  });
});
