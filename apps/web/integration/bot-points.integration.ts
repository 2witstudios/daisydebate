import { requireTestServices } from '@daisy/config';
import { isAppError } from '@daisy/errors';
import { createId } from '@paralleldrive/cuid2';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { botControlOptions, ownPointSpeech } from './bot-control.test-support';
import { withRoomRuntime } from './round-runtime.test-support';

setupRitewayBun();
requireTestServices(process.env);

/**
 * What a press came to: committed, or the refusal's code and reason. The
 * Round's legality refuses as a CONFLICT `illegal-command`; an AUTHORIZATION
 * would mean the agent's own binding failed, a different fault.
 */
const outcomeOf = async (press: Promise<unknown>) => {
  try {
    await press;
    return 'committed';
  } catch (error) {
    return isAppError(error)
      ? `${error.code}:${'reason' in error ? String(error.reason) : ''}`
      : 'failed';
  }
};

test('a bot speaker grants a point through the shared Round command path as its claim’s agent, only where its Round’s frozen fact lets bots interject (BOTI-1)', async () => {
  await withRoomRuntime(async (f) => {
    const { roundId, claim, operations } = await ownPointSpeech(f);
    // The bot's speech opened 20 s ago, past its 10 s protected start.
    await f.sql`update rounds set started_at=started_at-interval '20 seconds' where id=${roundId}`;
    await f.sql`update round_segments set started_at=started_at-interval '20 seconds' where id=${claim.scope.segmentId}`;
    await f.sql`update rounds set bot_interjections=true where id=${roundId}`;
    const live = (await f.store.getRound(roundId))!;
    const open = live.segments.find((s) => s.id === claim.scope.segmentId)!;
    const person = live.participants.find((p) => p.actorId === f.host.actorId)!;
    const press = (
      principal: Parameters<typeof operations.command>[0],
      expectedVersion: number,
      command: Parameters<typeof operations.command>[2]['command'],
    ) =>
      operations.command(principal, roundId, {
        version: 1,
        commandId: createId(),
        expectedVersion,
        command,
      });
    const offered = await press(
      { kind: 'human', actorId: f.host.actorId },
      live.version,
      {
        type: 'request_floor',
        participantId: person.id,
        sequence: open.sequence,
        kind: 'poi',
      },
    );
    const bot = {
      kind: 'agent' as const,
      serviceId: claim.scope.serviceId,
      agentRunId: claim.scope.agentRunId,
      roundId,
      participantId: claim.scope.roundParticipantId,
    };
    const grant = (expectedVersion: number) =>
      press(bot, expectedVersion, {
        type: 'grant_floor',
        participantId: claim.scope.roundParticipantId,
        sequence: open.sequence,
        requesterParticipantId: person.id,
      });
    // The same press in a Round whose frozen fact is off.
    await f.sql`update rounds set bot_interjections=false where id=${roundId}`;
    const off = await outcomeOf(grant(offered.resultingVersion));
    await f.sql`update rounds set bot_interjections=true where id=${roundId}`;
    const on = await outcomeOf(grant(offered.resultingVersion));
    const after = (await f.store.getRound(roundId))!;
    const commands = await f.sql<
      { type: string; service_id: string | null }[]
    >`select type, service_id from round_commands where round_id=${roundId} and type in ('request_floor','grant_floor') order by resulting_version`;
    assert({
      given:
        'a person’s offer against the bot speaker, then the bot’s grant through the shared path with its Round’s fact off, then on',
      should:
        'refuse the grant with the fact off, commit it with the fact on, hand the person the floor, and log the grant as the bot’s own run',
      actual: {
        off,
        on,
        holder:
          after.checkpoint.interjection.phase === 'speaking'
            ? after.checkpoint.interjection.holder_participant_id
            : null,
        commands,
      },
      expected: {
        off: 'CONFLICT:illegal-command',
        on: 'committed',
        holder: person.id,
        commands: [
          { type: 'request_floor', service_id: null },
          { type: 'grant_floor', service_id: claim.scope.serviceId },
        ],
      },
    });
  }, botControlOptions);
});
