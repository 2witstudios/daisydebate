import { assert, setupRitewayBun, test } from 'riteway/bun';
import { noopErrorReporter } from '@daisy/observability';
import { silentLogger } from '../../server/test-loggers.test-support';
import { member, origin } from '../auth/member-boundary.test-support';
import { composeClubRoutes, type ClubRouteDependencies } from './routes';

setupRitewayBun();

/** Every collaborator the create route must not reach refuses loudly. */
const never = (name: string) => async (): Promise<never> => {
  throw new Error(`${name} must not be called`);
};

const routes = (
  configured: boolean,
  created: string[],
  refusal?: 'adults-only' | 'not-allowed',
) =>
  composeClubRoutes({
    boundary: {
      logger: silentLogger,
      reporter: noopErrorReporter,
      origin: () => origin,
      identify: async () => member,
      limiter: () => ({
        consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
      }),
    },
    configured,
    released: async () => true,
    seats: {
      command: never('seats.command'),
      answer: never('seats.answer'),
      leave: never('seats.leave'),
    },
    reads: {
      managedClubs: never('managedClubs'),
      seatOf: never('seatOf'),
      seating: never('seating'),
      invitation: never('invitation'),
    },
    billing: {
      checkout: async () => ({ kind: 'unavailable' }) as const,
      portal: never('portal'),
      changeSeats: never('changeSeats'),
      invoices: never('invoices'),
      ownPremium: never('ownPremium'),
    },
    admitManager: never('admitManager'),
    createClub: async (_subject, club) => {
      if (refusal) return { refusal };
      created.push(club.name);
      return { organizationId: 'c'.repeat(24) };
    },
  } satisfies ClubRouteDependencies);

const start = (
  configured: boolean,
  created: string[],
  refusal?: 'adults-only' | 'not-allowed',
) =>
  routes(configured, created, refusal).create(
    new Request(`${origin}/api/clubs`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'school',
        name: 'Lakeside Debate',
        handle: 'lakeside-debate',
        seats: 3,
      }),
    }),
  );

test('Start a club creates nothing where Club cannot be sold (LAUNCH-19.3)', async () => {
  const unsold: string[] = [];
  const sold: string[] = [];
  const refused = await start(false, unsold);
  const created = await start(true, sold);
  assert({
    given: 'Club billing not configured, then configured',
    should:
      'refuse not-sold before the organisation command runs, and create the club only where it can be paid for',
    actual: [
      refused.status,
      await refused.json(),
      unsold,
      created.status,
      ((await created.json()) as { kind: string }).kind,
      sold,
    ],
    expected: [
      200,
      { kind: 'refused', refusal: 'not-sold' },
      [],
      200,
      'created',
      ['Lakeside Debate'],
    ],
  });
});

test('Start a club passes the age refusal through by name, and any other refusal stays neutral', async () => {
  const answer = async (refusal: 'adults-only' | 'not-allowed') =>
    (await start(true, [], refusal)).json();
  assert({
    given: 'the organisation command refusing for age, then for anything else',
    should:
      'answer adults-only so the form can say why, and not-allowed otherwise',
    actual: [await answer('adults-only'), await answer('not-allowed')],
    expected: [
      { kind: 'refused', refusal: 'adults-only' },
      { kind: 'refused', refusal: 'not-allowed' },
    ],
  });
});
