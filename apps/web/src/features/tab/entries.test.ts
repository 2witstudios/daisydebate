import type {
  EntryListView,
  JudgeListView,
} from '@daisy/protocol/lobby/entry-read';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { hostEntriesOf, hostJudgesOf } from './entries';

setupRitewayBun();

const id = (word: string) => word.padEnd(24, '0');
const varsity = { id: id('varsity'), name: 'Varsity debate', label: null };
const entry = (name: string, status: 'pending' | 'accepted') => ({
  id: id(name),
  name,
  status,
  rating: null,
  events: [varsity],
  minor: null,
  invitation: null,
});
const entryList: EntryListView = {
  lobbyId: id('lobby'),
  eventId: varsity.id,
  entriesVersion: 3,
  asOf: '2026-11-14T12:00:00.000Z',
  counts: {
    accepted: 1,
    pending: 1,
    declined: 0,
    withdrawn: 0,
    judges: 0,
    rooms: 0,
    judgesNeeded: null,
  },
  groups: [
    {
      responsible: { kind: 'self' },
      entryCount: 2,
      makers: [],
      unknownMakers: 0,
      judgesOwed: null,
      judgesNamed: 0,
      entries: [entry('ada', 'accepted'), entry('ben', 'pending')],
    },
  ],
  groupsNotShown: 0,
  capabilities: { manageEntries: true },
};
const judgeList: JudgeListView = {
  lobbyId: id('lobby'),
  events: [varsity],
  timeSlots: [],
  counts: { debaters: 2, judges: 0 },
  need: null,
  groups: [],
  invitations: [
    { id: id('invited'), name: 'priya_n', status: 'invited' },
    { id: id('declined'), name: 'sam_o', status: 'declined' },
  ],
  notShown: null,
  capabilities: { manageJudges: true },
};

describe('host roster screens', () => {
  test('an entry keeps its identity and says who it waits on', () => {
    const screen = hostEntriesOf(entryList, {
      current: varsity.name,
      position: '1 of 1',
      others: [],
    });
    assert({
      given: 'one accepted and one pending entry',
      should:
        'count the pending one as awaiting approval and carry each entry’s id for its controls',
      actual: [
        screen.lede,
        screen.groups[0]?.entries.map((row) => [row.id, row.status]),
      ],
      expected: [
        '1 entries accepted, 1 awaiting approval. 0 accepted eligible judges; panel demand is not shown.',
        [
          [id('ada'), 'accepted'],
          [id('ben'), 'not_answered'],
        ],
      ],
    });
  });

  test('invitations are listed apart from the judge pool', () => {
    assert({
      given: 'an unanswered and a declined judge invitation',
      should: 'list the waiting and the declined apart from each other',
      actual: hostJudgesOf(judgeList).invitations,
      expected: {
        unanswered: [{ id: id('invited'), name: 'priya_n' }],
        declined: [{ id: id('declined'), name: 'sam_o' }],
      },
    });
  });
});
