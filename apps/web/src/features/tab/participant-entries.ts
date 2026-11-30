import { z } from 'zod';
import type { EntryStatus } from '@daisy/protocol/lobby';
import { idSchema } from '@daisy/protocol/primitives';
import { commandAction } from './action';
import type { tournamentPageSchema } from './participant-page-read';

export const entryFormContextSchema = z.strictObject({
  lobbyId: idSchema,
  handle: z.string().regex(/^[a-z0-9-]{1,64}$/),
  actorId: idSchema,
  eventId: idSchema,
  commandId: idSchema,
  expected: z.int().positive(),
});
export type EntryFormContext = z.infer<typeof entryFormContextSchema>;

/** An entry's state in its entrant's words: the host's answer, once given. */
export const participantEntryWords: Readonly<Record<EntryStatus, string>> = {
  pending: 'Awaiting the host’s answer',
  accepted: 'Accepted',
  declined: 'Declined by the host',
  withdrawn: 'Withdrawn',
};

export function participantEntriesOf(
  tournament: z.infer<typeof tournamentPageSchema>,
  nextId: () => string,
) {
  const {
    id: lobbyId,
    name,
    handle,
    actorId,
    entries,
    submitted,
    schedule,
    registration,
  } = tournament;
  const listed = (entry: (typeof entries)[number]) => ({
    ...entry,
    answer: participantEntryWords[entry.status],
    event: schedule.find((row) => row.eventId === entry.eventId)?.event,
  });
  return {
    name,
    handle,
    entries: entries.map(listed),
    submitted: submitted.map(listed),
    registration: registration.map(
      ({ eventId, name, expected, divisions }) => ({
        eventId,
        name,
        divisions,
        action: commandAction<EntryFormContext>(
          'Enter event',
          { lobbyId, handle, actorId, eventId, expected, commandId: nextId() },
          true,
        ),
      }),
    ),
  };
}
