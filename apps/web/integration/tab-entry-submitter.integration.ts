import { requireTestServices } from '@daisy/config';
import { withRolledBackDatabase } from '@daisy/db/testing';
import { createTabStore } from '@daisy/db/tab';
import { createId } from '@paralleldrive/cuid2';
import { authorize } from '@daisy/auth/authorization';
import { errorCodeOf } from '@daisy/errors';
import { entryEnrollmentCommand } from '../src/features/tab/operations/entry-enrollment';
import { entryEnrollmentFacts } from '../src/features/tab/operations/entry-enrollment-facts';
import { readParticipantTournament } from '../src/features/tab/reads/participant-tournament';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { organizationStage } from './tab-tournament-organization.test-support';
import { leagueAdministrationStage } from './tab-tournament-league-administration.test-support';
import { setupStage } from './tab-tournament-setup.test-support';
import { entryEnrollmentStage } from './tab-tournament-entry-enrollment.test-support';
import { createBots, scriptClock } from './tab-tournament.test-support';
import { as } from './tab-tournament-organization-wiring.test-support';
setupRitewayBun();
const { databaseUrl } = requireTestServices(process.env);
test('authenticated entry makers survive retries and approval without being replaceable', async () => {
  await withRolledBackDatabase(databaseUrl, {
    seed: (sql) =>
      createBots(sql, [
        'Director',
        'Staff',
        'Coach',
        'Debater 1',
        'Debater 2',
        'Debater 3',
        'Debater 4',
      ]),
    work: async (database, bots, sql) => {
      const world = {
        database,
        sql,
        clock: scriptClock(),
        bots: Object.fromEntries(bots.map((bot) => [bot.name, bot])),
        made: new Map<string, string>(),
      };
      await organizationStage(world);
      await leagueAdministrationStage(world);
      await setupStage(world);
      await entryEnrollmentStage(world);
      const eventId = world.made.get('event')!;
      const rows =
        await sql`select name, submitted_by_user_id from entries where event_id=${eventId} order by name`;
      assert({
        given:
          'four actual self-submissions in one event, each replayed and then approved by the host',
        should:
          'retain exactly one distinct authenticated maker per entry rather than the approver',
        actual: rows.map(
          (row: { name: string; submitted_by_user_id: string | null }) => ({
            name: row.name,
            maker: row.submitted_by_user_id,
          }),
        ),
        expected: ['Debater 1', 'Debater 2', 'Debater 3', 'Debater 4'].map(
          (name) => ({ name, maker: world.bots[name]!.userId }),
        ),
      });
      const command = {
        type: 'accept-entry',
        entryId: world.made.get('Debater 1')!,
      } as const;
      const input = {
        commandId: createId(),
        newEntryId: createId(),
        now: world.clock.now(),
        senderUserId: world.bots.Director!.userId,
        host: true,
        command,
      };
      const loadedMaker = await createTabStore(database).entryEnrollmentCommand(
        {
          lobbyId: world.made.get('tournament-lobby')!,
          senderUserId: input.senderUserId,
          command,
          newId: input.newEntryId,
          now: input.now,
          notificationIds: createId,
        },
        async (session) =>
          entryEnrollmentFacts(await session.load(), input).entry
            ?.submittedByUserId,
      );
      assert({
        given:
          'the current fenced enrollment loader and facts mapper after host approval',
        should:
          'load the persisted maker directly without reconstructing event history',
        actual: loadedMaker,
        expected: world.bots['Debater 1']!.userId,
      });
      for (const replacement of [world.bots.Director!.userId, null]) {
        let refused = false;
        try {
          await sql.savepoint(async (child) => {
            await child`update entries set submitted_by_user_id=${replacement} where id=${world.made.get('Debater 1')!}`;
          });
        } catch (error) {
          refused =
            typeof error === 'object' &&
            error !== null &&
            'constraint' in error &&
            error.constraint === 'entries_submitter_immutable';
        }
        assert({
          given: 'a direct attempt to replace or remove the recorded maker',
          should: 'refuse the immutable provenance change',
          actual: refused,
          expected: true,
        });
      }
      const [after] =
        await sql`select submitted_by_user_id from entries where id=${world.made.get('Debater 1')!}`;
      assert({
        given: 'refused provenance mutations',
        should: 'leave the original maker unchanged',
        actual: after?.submitted_by_user_id,
        expected: world.bots['Debater 1']!.userId,
      });
      const forgedCommandId = createId();
      let forged = 'accepted';
      try {
        await entryEnrollmentCommand({
          store: createTabStore(database),
          authorize,
          now: world.clock.now,
          newId: createId,
        })(as(world.bots['Debater 1']!), world.made.get('tournament-lobby')!, {
          version: 1,
          commandId: forgedCommandId,
          expected: { entries: Number(world.made.get('entries-version')) },
          command: {
            type: 'submit-entry',
            eventId,
            name: 'Forged maker',
            memberActorIds: [world.bots['Debater 1']!.actorId],
            responsible: { kind: 'self' },
            division: null,
            submittedByUserId: world.bots.Director!.userId,
          },
        });
      } catch (error) {
        forged = errorCodeOf(error, 'INTERNAL');
      }
      assert({
        given: 'a client supplying its own maker field',
        should: 'reject the input without an entry or history receipt',
        actual: [
          forged,
          (
            await sql`select command_id from action_history where command_id=${forgedCommandId}`
          ).length,
          (
            await sql`select id from entries where event_id=${eventId} and name='Forged maker'`
          ).length,
        ],
        expected: ['VALIDATION', 0, 0],
      });

      // Historical unknown fixture, not a claim that the application submits without a maker.
      const unknownId = createId();
      await sql`insert into entries (id, lobby_id, event_id, name, status, responsible_kind)
        values (${unknownId}, ${world.made.get('tournament-lobby')!}, ${eventId}, 'Unknown historical maker', 'withdrawn', 'self')`;
      const unknownCommand = {
        type: 'accept-entry',
        entryId: unknownId,
      } as const;
      const unknownMaker = await createTabStore(
        database,
      ).entryEnrollmentCommand(
        {
          lobbyId: world.made.get('tournament-lobby')!,
          senderUserId: input.senderUserId,
          command: unknownCommand,
          newId: createId(),
          now: input.now,
          notificationIds: createId,
        },
        async (session) =>
          entryEnrollmentFacts(await session.load(), {
            ...input,
            command: unknownCommand,
          }).entry?.submittedByUserId,
      );
      let retcon = false;
      try {
        await sql.savepoint(async (child) => {
          await child`update entries set submitted_by_user_id=${world.bots.Director!.userId} where id=${unknownId}`;
        });
      } catch (error) {
        retcon =
          typeof error === 'object' &&
          error !== null &&
          'constraint' in error &&
          error.constraint === 'entries_submitter_immutable';
      }
      assert({
        given:
          'an existing entry with unknown maker beside known submissions in the same event',
        should: 'load explicit unknown and reject a fabricated maker',
        actual: [unknownMaker, retcon],
        expected: [null, true],
      });
      // INTAKE-9: a host's decline is its own answer, the entrant is told,
      // and the entries page the notice opens shows it.
      const [declinedEntrant] = await createBots(sql, ['Declined entrant']);
      if (!declinedEntrant) throw new Error('Entrant missing');
      await sql`update account_age set birth_month=to_char(now() - '25 years'::interval,'YYYY-MM'), version=version+1 where user_id=${declinedEntrant.userId}`;
      const lobbyId = world.made.get('tournament-lobby')!;
      const send = entryEnrollmentCommand({
        store: createTabStore(database),
        authorize,
        now: world.clock.now,
        newId: createId,
      });
      const version = async () =>
        Number(
          (
            await sql`select entries_version from events where id=${eventId}`
          )[0]!.entries_version,
        );
      const submitted = await send(as(declinedEntrant), lobbyId, {
        version: 1,
        commandId: createId(),
        expected: { entries: await version() },
        command: {
          type: 'submit-entry',
          eventId,
          name: 'Declined entrant',
          memberActorIds: [declinedEntrant.actorId],
          responsible: { kind: 'self' },
          division: null,
        },
      });
      const [pending] =
        await sql`select id from entries where event_id=${eventId} and name='Declined entrant'`;
      const answered = await send(as(world.bots.Director!), lobbyId, {
        version: 1,
        commandId: createId(),
        expected: { entries: await version() },
        command: { type: 'decline-entry', entryId: String(pending!.id) },
      });
      const page = await readParticipantTournament(
        createTabStore(database),
        as(declinedEntrant),
        lobbyId,
        null,
      );
      assert({
        given:
          'a member’s self entry the host declines, and the member opening the entries the notice links to',
        should:
          'store the host’s decline apart from a withdrawal, owe the member one answered-entry notice, and list the entry as declined',
        actual: [
          submitted.kind,
          answered.kind,
          (
            await sql`select status from entries where id=${String(pending!.id)}`
          )[0]?.status,
          (
            await sql`select kind from notifications where user_id=${declinedEntrant.userId} and entry_id=${String(pending!.id)}`
          ).map((row: { kind: string }) => row.kind),
          page?.entries.map(({ name, status }) => ({ name, status })),
        ],
        expected: [
          'accepted',
          'accepted',
          'declined',
          ['tournament_entry_answered'],
          [{ name: 'Declined entrant', status: 'declined' }],
        ],
      });
      // A coach who made an entry for someone else follows it on the same
      // page, apart from their own entries, without becoming its member.
      const [student] = await createBots(sql, ['Coached entrant']);
      if (!student) throw new Error('Student missing');
      const coached = createId();
      await sql`insert into entries (id, lobby_id, event_id, name, status, responsible_kind, submitted_by_user_id)
        values (${coached}, ${lobbyId}, ${eventId}, 'Coached entrant', 'pending', 'self', ${world.bots.Coach!.userId})`;
      await sql`insert into entry_members (entry_id, actor_id, event_id, lobby_id, entry_status)
        values (${coached}, ${student.actorId}, ${eventId}, ${lobbyId}, 'pending')`;
      const coachDecline = await send(as(world.bots.Director!), lobbyId, {
        version: 1,
        commandId: createId(),
        expected: { entries: await version() },
        command: { type: 'decline-entry', entryId: coached },
      });
      const coachPage = await readParticipantTournament(
        createTabStore(database),
        as(world.bots.Coach!),
        lobbyId,
        null,
      );
      const entrantPage = await readParticipantTournament(
        createTabStore(database),
        as(declinedEntrant),
        lobbyId,
        null,
      );
      assert({
        given:
          'an entry a coach made for another member, which the host declines (INTAKE-9)',
        should:
          'owe the coach the answered-entry notice and list the entry under the coach’s entries made, never as their own, and list none as made by the self entrant',
        actual: [
          coachDecline.kind,
          (
            await sql`select kind from notifications where user_id=${world.bots.Coach!.userId} and entry_id=${coached}`
          ).map((row: { kind: string }) => row.kind),
          coachPage?.entries ?? null,
          coachPage?.submitted.map(({ name, status }) => ({ name, status })),
          entrantPage?.submitted,
        ],
        expected: [
          'accepted',
          ['tournament_entry_answered'],
          [],
          [{ name: 'Coached entrant', status: 'declined' }],
          [],
        ],
      });
    },
  });
});
