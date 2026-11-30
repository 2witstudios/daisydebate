import { assert, setupRitewayBun, test } from 'riteway/bun';
import { localPublicationOf, mediaStatus } from './media-state.test-support';

setupRitewayBun();

test('a deliberately muted microphone requires actual publication evidence and a live grant', () => {
  assert({
    given:
      'a muted publication included in transport evidence, and absent, disconnected or ungranted variants',
    should: 'report muted only while connected and permitted',
    actual: [
      localPublicationOf({
        failure: null,
        connection: 'live',
        grants: ['microphone'],
        captured: ['microphone'],
        muted: true,
      }),
      localPublicationOf({
        failure: 'transient',
        connection: 'unavailable',
        grants: ['microphone'],
        captured: [],
        muted: true,
      }),
      localPublicationOf({
        failure: null,
        connection: 'live',
        grants: [],
        captured: [],
        muted: true,
      }),
    ],
    expected: ['muted', 'ill', null],
  });
});

test('reads running late do not call a published microphone reconnecting', () => {
  const during = (connection: 'out-of-date' | 'reconnecting') =>
    localPublicationOf({
      failure: null,
      connection,
      grants: ['microphone'],
      captured: ['microphone'],
      muted: false,
    });
  assert({
    given:
      'a microphone track still up while reads are out of date, then a real reconnect',
    should:
      'keep saying published, and say ill only when the connection is gone',
    actual: [during('out-of-date'), during('reconnecting')],
    expected: ['published', 'ill'],
  });
});

test('only what recovery is working on says it is reconnecting', () => {
  const released = (
    connection: 'reconnecting' | 'unavailable' | 'connecting',
    failure: 'transient' | 'definite' | 'refused' | 'replaced' | null,
  ) =>
    localPublicationOf({
      connection,
      failure,
      grants: undefined,
      captured: [],
      muted: false,
    });
  assert({
    given: 'what the session passes while released, for each outcome',
    should:
      'say ill while recovery works, disconnected when it will not, and nothing before a connection',
    actual: [
      released('reconnecting', null),
      released('unavailable', 'transient'),
      released('unavailable', 'definite'),
      released('unavailable', 'refused'),
      released('unavailable', 'replaced'),
      released('connecting', null),
    ],
    expected: [
      'ill',
      'ill',
      'disconnected',
      'disconnected',
      'disconnected',
      null,
    ],
  });
});

test('a muted microphone never reads as live, with or without a grant', () => {
  assert({
    given: 'a muted publication still captured after its grant is gone',
    should: 'say muted, not Mic live',
    actual: localPublicationOf({
      failure: null,
      connection: 'live',
      grants: [],
      captured: ['microphone'],
      muted: true,
    }),
    expected: 'muted',
  });
});

test('a granted microphone whose source failed is told by the status line, not as merely absent (ISSUE-1586)', () => {
  const granted = (
    trouble: Pick<
      Parameters<typeof localPublicationOf>[0],
      'illHealth' | 'missing'
    >,
  ) =>
    localPublicationOf({
      failure: null,
      connection: 'live',
      grants: ['microphone'],
      captured: [],
      muted: false,
      ...trouble,
    });
  assert({
    given:
      'a granted microphone not captured: its source failed, its device went missing, or nothing went wrong yet',
    should:
      'read failed where the status line names the microphone, and absent otherwise',
    actual: {
      publications: [
        granted({ illHealth: [['microphone', 'failure']] }),
        granted({ missing: ['microphone'] }),
        granted({}),
      ],
      statusNamesIt: mediaStatus('live', [], {
        illHealth: [['microphone', 'failure']],
        microphone: { granted: true, published: false, muted: false },
      }).message.includes('Your microphone could not start.'),
    },
    expected: {
      publications: ['failed', 'failed', 'absent'],
      statusNamesIt: true,
    },
  });
});
