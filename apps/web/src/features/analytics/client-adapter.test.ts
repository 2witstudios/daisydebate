import { describe, test, assert, setupRitewayBun } from 'riteway/bun';
import { sanitizeCapture, syncAnalytics } from './client-adapter';
import { unansweredConsent } from './consent';

setupRitewayBun();
describe('browser analytics admission', () => {
  test('SDK enrichment never bypasses product privacy', () => {
    const output = sanitizeCapture({
      event: 'page_viewed',
      properties: {
        area: 'home',
        distinct_id: 'anonymous',
        $current_url: 'https://daisy.test/?email=private',
        $referrer: 'private-referrer',
        $process_person_profile: false,
        email: 'private@example.test',
        $set: { name: 'Private' },
      },
    });
    assert({
      given: 'SDK URL, referrer, profile enrichment and unregistered fields',
      should: 'send only admitted properties and one scoped identity',
      actual: output?.properties,
      expected: {
        area: 'home',
        distinct_id: 'anonymous',
        anonymousId: 'anonymous',
        $geoip_disable: true,
        $process_person_profile: false,
      },
    });
    assert({
      given: 'automatic exception capture',
      should: 'refuse delivery',
      actual: sanitizeCapture({
        event: '$exception',
        properties: { distinct_id: 'anonymous', message: 'private' },
      }),
      expected: null,
    });
  });
  test('an event after sign-in carries no magic-link token (LAUNCH-3)', () => {
    const token = 'Zm9vYmFyLW1hZ2ljLWxpbmstdG9rZW4tZml4dHVyZQ';
    const confirmPage = `https://daisy.test/auth/confirm?token=${token}`;
    const output = sanitizeCapture({
      event: 'page_viewed',
      properties: {
        area: 'home',
        distinct_id: 'anonymous',
        $current_url: confirmPage,
        $pathname: `/auth/confirm?token=${token}`,
        $referrer: confirmPage,
        $initial_referrer: confirmPage,
        $set_once: { $initial_current_url: confirmPage },
      },
    });
    assert({
      given:
        'SDK enrichment that recorded the sign-in confirmation URL as page, referrer and first touch',
      should: 'deliver the event without the token anywhere',
      actual: [output?.event, JSON.stringify(output ?? null).includes(token)],
      expected: ['page_viewed', false],
    });
  });
  test('no keys and unanswered consent are inert', () => {
    assert({
      given: 'server rendering with no browser or keys',
      should: 'initialize nothing',
      actual: syncAnalytics({
        key: null,
        host: null,
        consent: unansweredConsent,
        userId: null,
      }),
      expected: undefined,
    });
  });
});
