import { openWebDatabase, type WebDatabase } from '../src/server/database';
import { hostWaits } from '@daisy/worker/host';
import {
  notificationPreferencesSchema,
  notificationShellSchema,
} from '@daisy/protocol/notifications';
import { createId } from '@paralleldrive/cuid2';
import { SQL } from 'bun';
import { assert } from 'riteway/bun';
import {
  canReadTournamentInbox,
  readNotificationItems,
} from '../src/features/notifications/read-notifications';
import { notificationEmailWords } from '../src/features/notifications/email/templates';
import { authorize } from '@daisy/auth/authorization';
import { createTabStore } from '@daisy/db/tab';
import { judgeRegistrationCommand } from '../src/features/tab/operations/judge-registration';
import { createBots, type World } from './tab-tournament.test-support';
import { as } from './tab-tournament-organization-wiring.test-support';

/** The real notification reader, running as the web role on the script's committed database. */
export async function withTournamentNotificationReader<T>(
  world: World,
  work: (store: WebDatabase) => Promise<T>,
): Promise<T> {
  if (!world.runtimeDatabaseUrl)
    throw new Error(
      'Notification proof needs the committed tournament database',
    );
  const client = new SQL(world.runtimeDatabaseUrl, {
    max: 3,
    connection: { role: 'daisy_web' },
  });
  const store = openWebDatabase({
    waits: hostWaits,
    url: world.runtimeDatabaseUrl,
    client,
    nextActorId: createId,
  });
  try {
    const [role] = await client`select current_user as role`;
    if (role?.role !== 'daisy_web')
      throw new Error('Notification proof must use runtime authority');
    return await work(store);
  } finally {
    await store.close();
    await client.close();
  }
}

/** Stage12 reads the notifications actually produced by the preceding tournament commands. */
export async function notificationsStage(world: World): Promise<void> {
  const lobbyId = world.made.get('tournament-lobby')!;
  const notices = await world.sql<
    {
      kind: string;
      user_id: string;
      fixture_id: string;
      tab_command_id: string;
    }[]
  >`
    select kind,user_id,fixture_id,tab_command_id from notifications where notification_lobby_id=${lobbyId}`;
  const kinds = new Set(notices.map((row) => row.kind));
  assert({
    given:
      'the real published, officiated and certified tournament from the preceding stages',
    should:
      'already have emitted assignments, replacements, draw changes, Room availability and result releases',
    actual: [
      'judge_assigned',
      'judge_replaced',
      'tournament_draw_changed',
      'tournament_room_ready',
      'tournament_results_released',
    ].every((kind) => kinds.has(kind)),
    expected: true,
  });
  const [duplicates] = await world.sql`select count(*)::int n from (
    select user_id,kind,fixture_id,tab_command_id from notifications where notification_lobby_id=${lobbyId}
    group by user_id,kind,fixture_id,tab_command_id having count(*)>1) d`;
  const [signals] =
    await world.sql`select count(*)::int n from notifications n where notification_lobby_id=${lobbyId}
    and (select count(*) from outbox o where o.kind='user.notification-delivered' and o.payload->'ids' ? n.id)<>1`;
  assert({
    given:
      'the genuine publication and certification retries and confirmed original judge command',
    should:
      'keep one inbox row and one content-free signal per recipient and command subject',
    actual: [duplicates!.n, signals!.n],
    expected: [0, 0],
  });
  await withTournamentNotificationReader(world, async (store) => {
    const input = {
      query: { unreadOnly: false, after: null },
      now: new Date().toISOString(),
    };
    const competitor = world.bots['Debater 1']!;
    const result = await readNotificationItems(store, {
      ...input,
      userId: competitor.userId,
    });
    const unrelated = await readNotificationItems(store, {
      ...input,
      userId: world.bots.Coach!.userId,
    });
    assert({
      given:
        'the actual participant and an unrelated account reading the existing Notifications feature',
      should:
        'show the participant a protected results link without scores, and give the unrelated account no tournament notices',
      actual: [
        result.items.some(
          (item) =>
            item.text === 'Your tournament results have been released.' &&
            item.href.startsWith('/tournaments/') &&
            item.href.includes('/standings?event='),
        ),
        unrelated.items.length,
      ],
      expected: [true, 0],
    });
    // The away email reads the same Tab standing, under the inbox's fences.
    await world.sql`update users set email=${`${competitor.userId}@daisy.test`} where id=${competitor.userId}`;
    const emails = await world.sql<{ id: string; kind: string }[]>`
      select e.id,n.kind from notification_emails e join notifications n on n.id=e.notification_id
      where n.user_id=${competitor.userId} and n.notification_lobby_id=${lobbyId}
        and n.kind='tournament_results_released'`;
    const emailed = await Promise.all(
      emails.map(async (email) => {
        const delivery = await store.readNotificationEmailDelivery(email.id, {
          canReadTournament: canReadTournamentInbox,
        });
        return delivery.kind === 'send'
          ? [delivery.item.kind, notificationEmailWords(delivery.item).href]
          : [delivery.kind];
      }),
    );
    assert({
      given:
        'the participant’s released tournament results, while they are away',
      should: 'owe an email that reads Tab’s standing and opens the standings',
      actual: [
        emailed.length > 0,
        emailed.every(
          ([kind, href]) =>
            kind === 'tournament_results_released' &&
            typeof href === 'string' &&
            href.includes('/standings?event='),
        ),
      ],
      expected: [true, true],
    });
    // Tab intake (INTAKE-8, 9): the host's answer to the competitor's own
    // entry stands and is emailed, opening the entries, never the answer.
    const [handle] =
      await world.sql`select handle from lobbies where id=${lobbyId}`;
    const entryPath = `/tournaments/${String(handle!.handle)}/entries`;
    const [entryEmail] = await world.sql<{ id: string }[]>`
      select e.id from notification_emails e join notifications n on n.id=e.notification_id
      where n.user_id=${competitor.userId} and n.notification_lobby_id=${lobbyId}
        and n.kind='tournament_entry_answered'`;
    const entryDelivery = entryEmail
      ? await store.readNotificationEmailDelivery(entryEmail.id, {
          canReadTournament: canReadTournamentInbox,
        })
      : null;
    // A judge who accepted their invitation is not asked again.
    const [acceptedJudge] = await world.sql<{ user_id: string }[]>`
      select n.user_id from notifications n join tournament_judges j on j.id=n.tournament_judge_id
      where n.kind='tournament_judge_invited' and n.notification_lobby_id=${lobbyId}
        and j.status='accepted' order by n.user_id limit 1`;
    const judgeInbox = acceptedJudge
      ? await readNotificationItems(store, {
          ...input,
          userId: acceptedJudge.user_id,
        })
      : null;
    assert({
      given:
        'the competitor whose entry the host accepted, and a judge who accepted their invitation',
      should:
        'show the competitor the answered entry and owe its email to the entries, and no longer show the judge the invitation',
      actual: [
        result.items.some(
          (item) =>
            item.text === 'The host answered your tournament entry.' &&
            item.href === entryPath,
        ),
        entryDelivery?.kind === 'send'
          ? [
              entryDelivery.item.kind,
              notificationEmailWords(entryDelivery.item).href,
            ]
          : entryDelivery?.kind,
        judgeInbox?.items.some(
          (item) =>
            item.text === 'You have been invited to judge a tournament.',
        ),
      ],
      expected: [true, ['tournament_entry_answered', entryPath], false],
    });
    // An unanswered invitation to judge stands for the account invited and
    // its email is sent (INTAKE-8), then goes once they answer.
    const [invitee] = await createBots(world.sql, ['Invited to judge']);
    if (!invitee) throw new Error('Invitee missing');
    await world.sql`update users set email=${`${invitee.userId}@daisy.test`} where id=${invitee.userId}`;
    const judges = judgeRegistrationCommand({
      store: createTabStore(world.database),
      authorize,
      now: world.clock.now,
      newId: createId,
      minorsReleased: async () => false,
    });
    const invited = await judges(as(world.bots.Director!), lobbyId, {
      version: 1,
      commandId: createId(),
      expected: {},
      command: {
        type: 'invite-judge',
        actorId: invitee.actorId,
        schoolOrganizationId: null,
        chairQualified: false,
      },
    });
    const invitationText = 'You have been invited to judge a tournament.';
    const tournamentPath = `/tournaments/${String(handle!.handle)}`;
    const inviteeInbox = await readNotificationItems(store, {
      ...input,
      now: new Date().toISOString(),
      userId: invitee.userId,
    });
    const [invitationEmail] = await world.sql<{ id: string }[]>`
      select e.id from notification_emails e join notifications n on n.id=e.notification_id
      where n.user_id=${invitee.userId} and n.kind='tournament_judge_invited'`;
    const invitationDelivery = invitationEmail
      ? await store.readNotificationEmailDelivery(invitationEmail.id, {
          canReadTournament: canReadTournamentInbox,
        })
      : null;
    const [judgeRow] =
      await world.sql`select id from tournament_judges where lobby_id=${lobbyId} and actor_id=${invitee.actorId}`;
    const declined = await judges(as(invitee), lobbyId, {
      version: 1,
      commandId: createId(),
      expected: {},
      command: {
        type: 'decline-judge-invitation',
        tournamentJudgeId: String(judgeRow!.id),
      },
    });
    const afterAnswer = await readNotificationItems(store, {
      ...input,
      now: new Date().toISOString(),
      userId: invitee.userId,
    });
    assert({
      given:
        'a member invited to judge while away, who then declines (INTAKE-8)',
      should:
        'show the invitation linking to the tournament and send its email there, then show it no more',
      actual: [
        invited.kind,
        inviteeInbox.items.some(
          (item) =>
            item.text === invitationText && item.href === tournamentPath,
        ),
        invitationDelivery?.kind === 'send'
          ? notificationEmailWords(invitationDelivery.item).href
          : invitationDelivery?.kind,
        declined.kind,
        afterAnswer.items.some((item) => item.text === invitationText),
      ],
      expected: ['accepted', true, tournamentPath, 'accepted', false],
    });
    const choices = await store.readNotificationPreferences({
      userId: competitor.userId,
    });
    const setPreferences = async (next: typeof choices) => {
      if (!world.http) {
        await store.writeNotificationPreferences({
          userId: competitor.userId,
          choices: next,
        });
        return;
      }
      const response = await world.http(
        competitor,
        '/api/notifications/preferences',
        notificationPreferencesSchema.parse({ version: 2, choices: next }),
      );
      if (!response.ok)
        throw new Error(`Notification preferences: HTTP ${response.status}`);
    };
    await setPreferences({
      ...choices,
      tournament_results_released: { in_app: false, email: true },
    });
    const hidden = await readNotificationItems(store, {
      ...input,
      userId: competitor.userId,
    });
    await setPreferences(choices);
    assert({
      given: 'the existing saved preference switches for the actual competitor',
      should:
        'suppress the released-results delivery and its unread count without deleting notification truth',
      actual: [
        hidden.items.some(
          (item) => item.text === 'Your tournament results have been released.',
        ),
        hidden.unread < result.unread,
      ],
      expected: [false, true],
    });
    // The shell's read (badge and toasts) asks for unread rows only, and
    // Tab's standing then visits only lobbies with an unread row (NTF-15).
    const unreadOnly = (now: string) =>
      readNotificationItems(store, {
        query: { unreadOnly: true, after: null },
        now,
        userId: competitor.userId,
      });
    const released = (items: readonly { readonly text: string }[]) =>
      items.some(
        (item) => item.text === 'Your tournament results have been released.',
      );
    const unreadBefore = await unreadOnly(new Date().toISOString());
    if (world.http) {
      const read = await world.http(competitor, '/api/notifications/read', {
        version: 1,
        kind: 'all',
      });
      if (!read.ok)
        throw new Error(`Mark notifications read: HTTP ${read.status}`);
      const shell = await world.http(competitor, '/api/notifications/shell');
      if (!shell.ok)
        throw new Error(`Notification shell: HTTP ${shell.status}`);
      const badge = notificationShellSchema.parse(await shell.json());
      assert({
        given: 'the member marked all notices read through the account route',
        should:
          'clear the unread badge and recent notices through the shell read',
        actual: [badge.unread, badge.recent.length],
        expected: [0, 0],
      });
    } else {
      await store.markNotificationsRead({
        userId: competitor.userId,
        notificationIds: 'all',
        at: new Date().toISOString(),
      });
    }
    const unreadAfter = await unreadOnly(new Date().toISOString());
    const everything = await readNotificationItems(store, {
      ...input,
      now: new Date().toISOString(),
      userId: competitor.userId,
    });
    assert({
      given:
        'the competitor’s unread-only read (the shell’s), before and after marking everything read',
      should:
        'list and count the unread results notice, then show and count no tournament notice while the full read still holds it',
      actual: [
        released(unreadBefore.items),
        unreadBefore.unread > 0,
        released(unreadAfter.items),
        unreadAfter.unread,
        released(everything.items),
      ],
      expected: [true, true, false, 0, true],
    });
  });
}
