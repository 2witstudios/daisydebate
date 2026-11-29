import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { entryDecisionEnvelope } from './entry-decision-form';
import { hostEntryEnvelope, hostEntryIntent } from './host-entry-form';
import {
  judgeInvitationEnvelope,
  judgeInvitationIntent,
} from './judge-invitation-form';
import {
  judgeInvitationResponseEnvelope,
  judgeInvitationResponses,
} from './judge-invitation-response-form';
import {
  registrationChoices,
  registrationEnvelope,
  registrationWords,
} from './registration-form';

setupRitewayBun();

const id = (word: string) => word.padEnd(24, '0');
const lobbyId = id('lobby');
const eventId = id('event');
const commandId = id('command');
const handle = 'autumn-open';
const form = (fields: Readonly<Record<string, string>>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const thrown = (work: () => unknown) => {
  try {
    work();
    return false;
  } catch {
    return true;
  }
};

describe('registration', () => {
  test('a host opens or closes an event at its own scope', () => {
    assert({
      given: 'a host choosing to open a closed event',
      should:
        'set entry.registration at the event, guarded by the settings version shown',
      actual: registrationEnvelope({
        eventId,
        settingsVersion: 4,
        commandId,
        handle,
        state: 'open',
      }),
      expected: {
        version: 1,
        commandId,
        expected: { settings: 4 },
        command: {
          type: 'set-setting',
          scope: { kind: 'event', id: eventId },
          key: 'entry.registration',
          value: { state: 'open' },
          hold: 'default',
        },
      },
    });
  });

  test('each state offers only a change', () => {
    const window = {
      state: 'window',
      opensAt: '2026-12-01T09:00:00.000Z',
      closesAt: '2026-12-08T17:30:00.000Z',
    } as const;
    assert({
      given: 'a closed, an open and a windowed registration',
      should: 'offer the other state, or both, and say the window in UTC',
      actual: [
        registrationChoices({ state: 'closed' }),
        registrationChoices({ state: 'open' }),
        registrationChoices(window),
        registrationWords(window),
      ],
      expected: [
        ['open'],
        ['closed'],
        ['open', 'closed'],
        'Registration opens 2026-12-01 09:00 UTC and closes 2026-12-08 17:30 UTC.',
      ],
    });
  });
});

describe('entry decision', () => {
  const context = {
    lobbyId,
    handle,
    eventId,
    entryId: id('entry'),
    entriesVersion: 7,
    commandId,
    decision: 'accept',
  } as const;

  test('accept and decline name the entry under the version shown', () => {
    assert({
      given: 'a host accepting and declining a pending entry',
      should: 'send the matching command, guarded by the entries version',
      actual: [
        entryDecisionEnvelope(context),
        entryDecisionEnvelope({ ...context, decision: 'decline' }),
      ].map(({ lobbyId: lobby, envelope }) => [
        lobby,
        envelope.expected,
        envelope.command,
      ]),
      expected: [
        [
          lobbyId,
          { entries: 7 },
          { type: 'accept-entry', entryId: id('entry') },
        ],
        [
          lobbyId,
          { entries: 7 },
          { type: 'decline-entry', entryId: id('entry') },
        ],
      ],
    });
  });

  test('a tampered context is refused before any command is built', () => {
    assert({
      given: 'a context whose entry is not an identifier',
      should: 'throw rather than send it',
      actual: thrown(() =>
        entryDecisionEnvelope({ ...context, entryId: 'entry; drop' }),
      ),
      expected: true,
    });
  });
});

describe('host entry', () => {
  const context = {
    lobbyId,
    handle,
    eventId,
    entriesVersion: 7,
    commandId,
    divisions: ['novice'],
  };

  test('tab staff enter one account that answers for itself', () => {
    const intent = hostEntryIntent(
      context,
      form({ username: ' Ada_L ', name: '', division: 'novice' }),
    );
    assert({
      given: 'a username with no entry name and a listed division',
      should:
        'canonicalize the username, name the entry after it and enter that actor alone',
      actual: hostEntryEnvelope(intent, id('actor')),
      expected: {
        version: 1,
        commandId,
        expected: { entries: 7 },
        command: {
          type: 'submit-entry',
          eventId,
          name: 'ada_l',
          memberActorIds: [id('actor')],
          responsible: { kind: 'self' },
          division: 'novice',
        },
      },
    });
  });

  test('only a displayed division and a well-formed username are read', () => {
    assert({
      given: 'a division the form never offered, and a malformed username',
      should: 'refuse both',
      actual: [
        { username: 'ada_l', name: '', division: 'varsity' },
        { username: 'not a username', name: '', division: '' },
      ].map((fields) => thrown(() => hostEntryIntent(context, form(fields)))),
      expected: [true, true],
    });
  });
});

describe('judge invitation', () => {
  const context = { lobbyId, handle, commandId, schools: [id('school')] };

  test('tab staff invite one account, with its school and chair standing', () => {
    const intent = judgeInvitationIntent(
      context,
      form({ username: 'Priya_N', school: id('school'), chair: 'on' }),
    );
    const alone = judgeInvitationIntent(
      context,
      form({ username: 'priya_n', school: '' }),
    );
    assert({
      given: 'an invitation from a listed school, and one with no school',
      should: 'invite that actor for every event, with no version to guard',
      actual: [intent, alone].map(
        (one) => judgeInvitationEnvelope(one, id('actor')).command,
      ),
      expected: [
        {
          type: 'invite-judge',
          actorId: id('actor'),
          schoolOrganizationId: id('school'),
          chairQualified: true,
        },
        {
          type: 'invite-judge',
          actorId: id('actor'),
          schoolOrganizationId: null,
          chairQualified: false,
        },
      ],
    });
  });

  test('only a displayed school is read', () => {
    assert({
      given: 'a school the form never offered',
      should: 'refuse it',
      actual: thrown(() =>
        judgeInvitationIntent(
          context,
          form({ username: 'priya_n', school: id('other') }),
        ),
      ),
      expected: true,
    });
  });

  test('an invited judge gets both answers, each its own command', () => {
    let next = 0;
    const responses = judgeInvitationResponses(
      {
        id: lobbyId,
        handle,
        judgeInvitation: { tournamentJudgeId: id('judge') },
      },
      () => id(`command${(next += 1)}`),
    );
    assert({
      given: 'a tournament page with an unanswered invitation, and one without',
      should:
        'offer accept first and decline, with distinct command identities, and nothing otherwise',
      actual: [
        responses.map((response) => [
          response.label,
          response.primary,
          judgeInvitationResponseEnvelope(response.command).command,
          response.command.commandId,
        ]),
        judgeInvitationResponses(
          { id: lobbyId, handle, judgeInvitation: null },
          () => commandId,
        ),
      ],
      expected: [
        [
          [
            'Accept and judge',
            true,
            {
              type: 'accept-judge-invitation',
              tournamentJudgeId: id('judge'),
            },
            id('command1'),
          ],
          [
            'Decline',
            false,
            {
              type: 'decline-judge-invitation',
              tournamentJudgeId: id('judge'),
            },
            id('command2'),
          ],
        ],
        [],
      ],
    });
  });
});
