import { assert, setupRitewayBun, test } from 'riteway/bun';
import { participantEntriesOf } from './participant-entries';

setupRitewayBun();

const id = (word: string) => word.padEnd(24, '0');
const entry = (
  name: string,
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn',
) => ({
  entryId: id(name),
  eventId: id('event'),
  event: 'Varsity LD',
  name,
  status,
});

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
      'show each with its event and the host’s answer in words, the entries they made apart from their own, even with no schedule to read',
    actual: [
      view.entries.map(({ name, event, answer }) => [name, event, answer]),
      view.submitted.map(({ name, event, answer }) => [name, event, answer]),
    ],
    expected: [
      [
        ['own-waiting', 'Varsity LD', 'Awaiting the host’s answer'],
        ['own-no', 'Varsity LD', 'Declined by the host'],
      ],
      [['student-yes', 'Varsity LD', 'Accepted']],
    ],
  });
});
