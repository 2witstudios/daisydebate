import { refuseCapacity } from '@daisy/db/testing';
import { expect } from 'bun:test';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import { audienceSettingsOf } from './audience-settings';

setupRitewayBun();

const clock = { now: () => '2026-11-30T12:00:00.000Z' };
/** Every read answers a marker, except the watch history, which runs `history`. */
const app = (history: () => Promise<never[]>) => ({
  clock,
  database: {
    readNotificationPreferences: async () => 'preferences',
    readNotificationPresentation: async () => 'presentation',
    listWatchHistory: history,
    readMessageRequestPolicy: async () => 'message requests',
  } as unknown as Parameters<typeof audienceSettingsOf>[0]['database'],
});

test('Settings keeps its page when one of its audience reads is refused (ISSUE-1587)', async () => {
  assert({
    given: 'the four reads answering, then the watch history waited out',
    should: 'return all four, then nothing for this render',
    actual: [
      await audienceSettingsOf(
        app(async () => []),
        'member',
      ),
      await audienceSettingsOf(
        app(() =>
          Promise.reject(refuseCapacity({ lane: 'social', reason: 'expired' })),
        ),
        'member',
      ),
    ],
    expected: [
      {
        preferences: 'preferences',
        presentation: 'presentation',
        history: [],
        messageRequestSetting: 'message requests',
      },
      null,
    ],
  });
});

test('an audience read failing for any other reason still fails Settings', async () => {
  await expect(
    audienceSettingsOf(
      app(() => Promise.reject(new Error('down'))),
      'member',
    ),
  ).rejects.toThrow('down');
});
