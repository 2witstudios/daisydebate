import { createAppError } from '@daisy/errors';
import { and, eq } from 'drizzle-orm';
import { mediaId } from './media-session-authority';
import { mediaParticipants, mediaSessions } from './schema/media-sessions';
import type { Tx } from './tx';
import { notifyWork } from './work-wake';

export const mediaBindingFields = {
  sessionId: mediaSessions.id,
  roomName: mediaSessions.roomName,
  roundId: mediaSessions.roundId,
  roundParticipantId: mediaParticipants.roundParticipantId,
  identity: mediaParticipants.identity,
};

/** Caller already holds canonical account and Round fences; session comes last. */
export async function bindMediaParticipant(
  tx: Tx,
  input: {
    readonly roundId: string;
    readonly roundParticipantId: string;
    readonly nextId: () => string;
  },
) {
  const created = await tx
    .insert(mediaSessions)
    .values({
      id: mediaId(input.nextId()),
      roundId: input.roundId,
      roomName: mediaId(input.nextId()),
    })
    .onConflictDoNothing({ target: mediaSessions.roundId })
    .returning({ id: mediaSessions.id });
  // The first speaker's capture waits on this session: wake the capture
  // worker on commit instead of leaving it to the next scan (ISSUE-1590).
  if (created.length > 0) await notifyWork(tx, 'media');
  const [session] = await tx
    .select()
    .from(mediaSessions)
    .where(eq(mediaSessions.roundId, input.roundId))
    .for('update');
  if (!session || session.endedAt)
    throw createAppError('CONFLICT', 'Round media has ended');
  await tx
    .insert(mediaParticipants)
    .values({
      id: mediaId(input.nextId()),
      sessionId: session.id,
      roundId: input.roundId,
      roundParticipantId: input.roundParticipantId,
      identity: mediaId(input.nextId()),
    })
    .onConflictDoNothing({
      target: [
        mediaParticipants.sessionId,
        mediaParticipants.roundParticipantId,
      ],
    });
  const [binding] = await tx
    .select(mediaBindingFields)
    .from(mediaSessions)
    .innerJoin(
      mediaParticipants,
      eq(mediaParticipants.sessionId, mediaSessions.id),
    )
    .where(
      and(
        eq(mediaSessions.id, session.id),
        eq(mediaParticipants.roundParticipantId, input.roundParticipantId),
      ),
    );
  if (!binding) throw createAppError('INTERNAL');
  return binding;
}
