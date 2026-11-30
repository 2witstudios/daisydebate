import { instantMs } from '@daisy/clock';
import { requireTestServices } from '@daisy/config';
import { createId } from '@paralleldrive/cuid2';
import { drizzle } from 'drizzle-orm/bun-sql';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { notificationOperations, oweNotifications } from '../src/notifications';
import { resurfaceNotifications } from '../src/notifications/owe';
import { createAuthorizationSubject } from './authorization.test-support';
import { withFixture, type Fixture } from './constraint-helpers';

setupRitewayBun();
const { databaseUrl } = requireTestServices(process.env);

const MINUTE = 60_000;
const start = instantMs('2026-11-01T12:00:00.000Z');
const minute = (n: number) => new Date(start + n * MINUTE).toISOString();
const noTournament = { canReadTournament: () => false };

type Email = {
  readonly id: string;
  readonly notification_id: string | null;
  readonly state: string;
  readonly due: string;
};

/** A member with a verified address, and a way to owe them friend requests. */
const withMember = (
  body: (env: {
    readonly f: Fixture;
    readonly database: ReturnType<typeof drizzle>;
    readonly member: { readonly userId: string; readonly actorId: string };
    readonly notifications: ReturnType<typeof notificationOperations>;
    /** One pending friend request from a new member, owed at minute `n`. */
    readonly request: (n: number) => Promise<{
      readonly low: string;
      readonly high: string;
    }>;
    readonly emails: () => Promise<readonly Email[]>;
  }) => Promise<void>,
) =>
  withFixture(databaseUrl, async (f) => {
    const member = await createAuthorizationSubject(f);
    await f.sql`update users set email=${`${member.userId}@daisy.test`} where id=${member.userId}`;
    const database = drizzle({ client: f.sql });
    const notifications = notificationOperations({ database });
    try {
      await body({
        f,
        database,
        member,
        notifications,
        request: async (n) => {
          const asker = await createAuthorizationSubject(f);
          const [low, high] = [asker.actorId, member.actorId].sort();
          await f.sql`insert into contact_pairs(low_actor_id,high_actor_id) values(${low},${high})`;
          await f.sql`insert into friendships(low_actor_id,high_actor_id,requester_actor_id,state,requested_at)
            values(${low},${high},${asker.actorId},'pending',${minute(n)}::timestamptz)`;
          await database.transaction((tx) =>
            oweNotifications(tx, {
              kind: 'friend_request_received',
              subject: {
                friendship_low_actor_id: low!,
                friendship_high_actor_id: high!,
              },
              recipients: [{ userId: member.userId, about: asker.actorId }],
              at: minute(n),
              nextId: createId,
            }),
          );
          return { low: low!, high: high! };
        },
        emails: async () =>
          (await f.sql`select e.id,e.notification_id,e.state,
              to_char(e.next_attempt_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as due
            from notification_emails e
            where e.user_id=${member.userId}
            order by e.created_at,e.id`) as Email[],
      });
    } finally {
      await f.sql`delete from notifications where user_id=${member.userId}`;
      await f.sql`delete from contact_pairs
        where low_actor_id=${member.actorId} or high_actor_id=${member.actorId}`;
    }
  });

test('each emailed notification owes its own email, due after its wait', async () => {
  await withMember(async (env) => {
    await env.request(0);
    await env.request(5);
    const emails = await env.emails();
    assert({
      given: 'friend requests at minutes 0 and 5 (a quiet wait)',
      should: 'owe one email about each, due 15 minutes after its own moment',
      actual: {
        notifications: new Set(emails.map((e) => e.notification_id)).size,
        emails: emails.map(({ state, due }) => [state, due]),
      },
      expected: {
        notifications: 2,
        emails: [
          ['queued', minute(15)],
          ['queued', minute(20)],
        ],
      },
    });
  });
});

test('a notification brought back while its email waits keeps one email, pushed back', async () => {
  await withMember(async (env) => {
    const friendship = await env.request(0);
    await env.database.transaction((tx) =>
      resurfaceNotifications(tx, {
        kind: 'friend_request_received',
        subject: {
          friendship_low_actor_id: friendship.low,
          friendship_high_actor_id: friendship.high,
        },
        userIds: [env.member.userId],
        at: minute(10),
        nextId: createId,
      }),
    );
    assert({
      given: 'a request at minute 0 brought back at minute 10',
      should: 'keep its one queued email, now due at minute 25',
      actual: (await env.emails()).map(({ state, due }) => [state, due]),
      expected: [['queued', minute(25)]],
    });
  });
});

test('a notification that keeps coming back is still emailed within the hour, and never sooner than a wait it already has', async () => {
  await withMember(async (env) => {
    const friendship = await env.request(0);
    const resurface = (n: number) =>
      env.database.transaction((tx) =>
        resurfaceNotifications(tx, {
          kind: 'friend_request_received',
          subject: {
            friendship_low_actor_id: friendship.low,
            friendship_high_actor_id: friendship.high,
          },
          userIds: [env.member.userId],
          at: minute(n),
          nextId: createId,
        }),
      );
    await resurface(70);
    const capped = (await env.emails()).map(({ due }) => due);
    // A postpone already holds it past the cap: a resurface keeps that.
    await env.f
      .sql`update notification_emails set next_attempt_at=${minute(120)}::timestamptz
      where user_id=${env.member.userId} and state='queued'`;
    await resurface(80);
    assert({
      given:
        'a request owed at minute 0 (due 15) brought back at minute 70, then held to minute 120 and brought back again',
      should:
        'push it back only to minute 75, its first due time plus an hour, and never pull a later wait earlier',
      actual: { capped, kept: (await env.emails()).map(({ due }) => due) },
      expected: { capped: [minute(75)], kept: [minute(120)] },
    });
  });
});

test('an email is about its one notification while it is unread and stands', async () => {
  await withMember(async (env) => {
    await env.request(0);
    await env.request(1);
    const [first, second] = await env.emails();
    const read = async (id: string) => {
      const delivery = await env.notifications.readNotificationEmailDelivery(
        id,
        noTournament,
      );
      return delivery.kind === 'send'
        ? [delivery.item.kind, delivery.item.id]
        : delivery;
    };
    const before = await read(first!.id);
    await env.notifications.markNotificationsRead({
      userId: env.member.userId,
      notificationIds: [first!.notification_id!],
      at: minute(2),
    });
    const afterRead = await read(first!.id);
    // The other request is answered: it no longer stands.
    await env.f
      .sql`update friendships set state='accepted',accepted_at=requested_at
      where high_actor_id=${env.member.actorId} or low_actor_id=${env.member.actorId}`;
    assert({
      given: 'two requests, then the first read, then the second answered',
      should:
        'send the first about itself, then cancel each as owed nothing once read or answered',
      actual: [before, afterRead, await read(second!.id)],
      expected: [
        ['friend_request_received', first!.notification_id],
        { kind: 'cancel', errorCode: 'not-owed' },
        { kind: 'cancel', errorCode: 'not-owed' },
      ],
    });
  });
});

test('a member who stopped all email, or this kind of email, is owed none', async () => {
  await withMember(async (env) => {
    await env.notifications.writeNotificationPreferences({
      userId: env.member.userId,
      choices: {
        ...(await env.notifications.readNotificationPreferences({
          userId: env.member.userId,
        })),
        friend_request_received: { in_app: true, email: false },
      },
    });
    await env.request(0);
    const kindOff = (await env.emails()).length;
    await env.notifications.writeNotificationPreferences({
      userId: env.member.userId,
      choices: {
        ...(await env.notifications.readNotificationPreferences({
          userId: env.member.userId,
        })),
        friend_request_received: { in_app: true, email: true },
      },
    });
    await env.notifications.stopNotificationEmail({
      userId: env.member.userId,
    });
    await env.request(1);
    assert({
      given: 'the kind’s email off, then on but all notification email stopped',
      should: 'owe no email either time',
      actual: { kindOff, stopped: (await env.emails()).length },
      expected: { kindOff: 0, stopped: 0 },
    });
  });
});

test('an email postponed while its member is online waits again, or ends for a newer one', async () => {
  await withMember(async (env) => {
    const friendship = await env.request(0);
    const claim = async () => {
      await env.f
        .sql`update notification_emails set next_attempt_at=clock_timestamp()
        where state='queued' and user_id=${env.member.userId}`;
      const claims = await env.notifications.claimNotificationEmails({
        limit: 50,
        leaseMs: 60_000,
        maxAttempts: 8,
        nextToken: () => `${createId()}${createId()}`,
      });
      const mine = new Set((await env.emails()).map((e) => e.id));
      return claims.find((c) => mine.has(c.id))!;
    };
    const held = await claim();
    await env.notifications.postponeNotificationEmail({
      id: held.id,
      token: held.token,
      until: minute(30),
    });
    const waited = (await env.emails()).map(({ state }) => state);
    const again = await claim();
    // Brought back while this one is held: a second email is queued for it.
    await env.database.transaction((tx) =>
      resurfaceNotifications(tx, {
        kind: 'friend_request_received',
        subject: {
          friendship_low_actor_id: friendship.low,
          friendship_high_actor_id: friendship.high,
        },
        userIds: [env.member.userId],
        at: minute(31),
        nextId: createId,
      }),
    );
    await env.notifications.postponeNotificationEmail({
      id: again.id,
      token: again.token,
      until: minute(45),
    });
    assert({
      given:
        'a held email postponed, then held again while its notification comes back',
      should: 'go back to the queue, then end and leave the newer one queued',
      actual: { waited, after: (await env.emails()).map(({ state }) => state) },
      expected: { waited: ['queued'], after: ['cancelled', 'queued'] },
    });
  });
});

test('the ceiling count keeps a sent email whose notification is gone, and counts another worker’s held one', async () => {
  await withMember(async (env) => {
    const friendship = await env.request(0);
    await env.request(1);
    const [first, second] = await env.emails();
    await env.f.sql`update notification_emails set state='sent',
      completed_at=clock_timestamp() where id=${first!.id}`;
    const since = new Date(Date.now() - 60 * MINUTE).toISOString();
    const afterWindow = new Date(Date.now() + 60 * MINUTE).toISOString();
    const count = (from: string, except: readonly string[] = []) =>
      env.notifications.countNotificationEmailsSpent({
        userId: env.member.userId,
        since: from,
        except,
      });
    const sentBefore = await count(since);
    // The request is withdrawn: the friendship, and its notification, go.
    await env.f.sql`delete from friendships
      where low_actor_id=${friendship.low} and high_actor_id=${friendship.high}`;
    const gone = await env.f.sql`select notification_id from notification_emails
      where id=${first!.id}`;
    const queued = (
      await env.notifications.readNotificationEmailDelivery(
        second!.id,
        noTournament,
      )
    ).kind;
    const sentAfter = await count(since);
    // A send that may have reached the provider counts as sent.
    const unknownId = createId();
    await env.f
      .sql`insert into notification_emails(id,user_id,notification_id,state,attempts,
        next_attempt_at,last_error_code,completed_at)
      values(${unknownId},${env.member.userId},null,'failed',8,clock_timestamp(),
        'delivery-unknown',clock_timestamp())`;
    const withUnknown = await count(since);
    await env.f.sql`delete from notification_emails where id=${unknownId}`;
    const later = await count(afterWindow);
    // Another worker holds the queued one now.
    await env.f
      .sql`update notification_emails set next_attempt_at=clock_timestamp()
      where id=${second!.id}`;
    await env.notifications.claimNotificationEmails({
      limit: 50,
      leaseMs: 60_000,
      maxAttempts: 8,
      nextToken: () => `${createId()}${createId()}`,
    });
    assert({
      given:
        'one email sent now and one queued, then the sent one’s notification deleted with its friendship',
      should:
        'count the sent one before and after the delete and a possibly delivered one too, none after the window, keep the job without its notification, and count a held job as held for anyone but its own batch',
      actual: {
        sentBefore,
        sentAfter,
        withUnknown,
        later,
        gone: gone.map(
          (row: { notification_id: string | null }) => row.notification_id,
        ),
        queued,
        heldByAnother: await count(since),
        heldByMe: await count(since, [second!.id]),
      },
      expected: {
        sentBefore: { sent: 1, held: 0 },
        sentAfter: { sent: 1, held: 0 },
        withUnknown: { sent: 2, held: 0 },
        later: { sent: 0, held: 0 },
        gone: [null],
        queued: 'send',
        heldByAnother: { sent: 1, held: 1 },
        heldByMe: { sent: 1, held: 0 },
      },
    });
  });
});

test('a trial-used email is for an adult only (LAUNCH-11 youth rule)', async () => {
  await withMember(async (env) => {
    const roundId = await env.f.round();
    const bornIn = async (birthMonth: string) =>
      env.f.sql`insert into account_age(user_id,birth_month,version,recorded_at)
        values(${env.member.userId},${birthMonth},1,now())
        on conflict (user_id) do update set birth_month=excluded.birth_month,
          version=account_age.version+1`;
    await bornIn('1990-01');
    await env.database.transaction((tx) =>
      oweNotifications(tx, {
        kind: 'premium_trial_used',
        subject: { round_id: roundId },
        recipients: [{ userId: env.member.userId, about: null }],
        at: minute(0),
        nextId: createId,
      }),
    );
    const [email] = await env.emails();
    const read = async () => {
      const delivery = await env.notifications.readNotificationEmailDelivery(
        email!.id,
        noTournament,
      );
      return delivery.kind === 'send' ? delivery.item : delivery;
    };
    const adult = await read();
    const year = new Date().getUTCFullYear() - 14;
    await bornIn(`${year}-01`);
    assert({
      given:
        'a trial-used notification read for an adult, then for a 14-year-old',
      should: 'send to the adult a day later, and owe the minor nothing',
      actual: {
        due: email!.due,
        adult: adult.kind === 'premium_trial_used' ? adult.trial : adult,
        minor: await read(),
      },
      expected: {
        due: minute(24 * 60),
        adult: 'casual_ai_judge',
        minor: { kind: 'cancel', errorCode: 'not-owed' },
      },
    });
  });
});
