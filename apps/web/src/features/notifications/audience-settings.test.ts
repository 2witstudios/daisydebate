import { refuseCapacity } from '@daisy/db/testing';
import { expect } from 'bun:test';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { audienceSettingsOf } from './audience-settings';

setupRitewayBun();

const clock = { now: () => '2026-11-30T12:00:00.000Z' };
const refused = () =>
  Promise.reject(refuseCapacity({ lane: 'social', reason: 'expired' }));
type Reads = {
  readonly preferences?: () => Promise<unknown>;
  readonly presentation?: () => Promise<unknown>;
  readonly history?: () => Promise<unknown>;
  readonly messageRequests?: () => Promise<unknown>;
};
/** Every read answers a marker unless the case replaces it. */
const app = (reads: Reads = {}) => ({
  clock,
  database: {
    readNotificationPreferences:
      reads.preferences ?? (async () => 'preferences'),
    readNotificationPresentation:
      reads.presentation ?? (async () => 'presentation'),
    listWatchHistory: reads.history ?? (async () => []),
    readMessageRequestPolicy:
      reads.messageRequests ?? (async () => 'message requests'),
  } as unknown as Parameters<typeof audienceSettingsOf>[0]['database'],
});

test('a refused audience read leaves only its own Settings section out (ISSUE-1587)', async () => {
  assert({
    given:
      'every read answering, then the watch history, the notification choices and the message-request setting each refused alone',
    should: 'return every section, then all but the refused one',
    actual: [
      await audienceSettingsOf(app(), 'member'),
      await audienceSettingsOf(app({ history: refused }), 'member'),
      await audienceSettingsOf(app({ preferences: refused }), 'member'),
      await audienceSettingsOf(app({ messageRequests: refused }), 'member'),
    ],
    expected: [
      {
        notifications: {
          preferences: 'preferences',
          presentation: 'presentation',
        },
        history: [],
        messageRequestSetting: 'message requests',
      },
      {
        notifications: {
          preferences: 'preferences',
          presentation: 'presentation',
        },
        history: null,
        messageRequestSetting: 'message requests',
      },
      {
        notifications: null,
        history: [],
        messageRequestSetting: 'message requests',
      },
      {
        notifications: {
          preferences: 'preferences',
          presentation: 'presentation',
        },
        history: [],
        messageRequestSetting: null,
      },
    ],
  });
});

test('an audience read failing for any other reason still fails Settings', async () => {
  await expect(
    audienceSettingsOf(
      app({ history: () => Promise.reject(new Error('down')) }),
      'member',
    ),
  ).rejects.toThrow('down');
});

test('a refused notification read never hides the other one failing', async () => {
  await expect(
    audienceSettingsOf(
      app({
        preferences: refused,
        presentation: () => Promise.reject(new Error('down')),
      }),
      'member',
    ),
  ).rejects.toThrow('down');
});
