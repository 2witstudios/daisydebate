import { assert, setupRitewayBun, test } from 'riteway/bun';
import { participantEntriesOf } from './participant-entries';

setupRitewayBun();

const id = (word: string) => word.padEnd(24, '0');
const entry = (
  name: string,
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn',
) => ({ entryId: id(name), eventId: id('event'), name, status });

test('an entrant reads the host’s answer where the notice opens', () => {
  const view = participantEntriesOf(
    {
      id: id('lobby'),
      name: 'Spring Open',
      handle: 'spring-open',
      actorId: id('actor'),
      status: 'open',
      host: false,
      tournamentReadable: true,
      judgeInvitation: null,
      entries: [entry('own-waiting', 'pending'), entry('own-no', 'declined')],
      submitted: [entry('student-yes', 'accepted')],
      registration: [],
      schedule: [],
      ownRooms: [],
    },
    () => id('command'),
  );
  assert({
    given:
      'the member’s pending and declined entries, and an entry they made for a student (INTAKE-9)',
    should:
      'show each with the host’s answer in words, the entries they made apart from their own',
    actual: [
      view.entries.map(({ name, answer }) => [name, answer]),
      view.submitted.map(({ name, answer }) => [name, answer]),
    ],
    expected: [
      [
        ['own-waiting', 'Awaiting the host’s answer'],
        ['own-no', 'Declined by the host'],
      ],
      [['student-yes', 'Accepted']],
    ],
  });
});
