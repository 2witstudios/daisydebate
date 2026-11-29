import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { documentSourceSchema } from './document-source';

setupRitewayBun();

const source = {
  url: 'https://example.org/report',
  site: 'example.org',
  author: null,
  publishedOn: '2026-09-01',
  capturedAt: '2026-10-05T18:00:00.000Z',
};
const accepts = (value: unknown) =>
  documentSourceSchema.safeParse(value).success;

describe('documentSourceSchema', () => {
  test('a saved page’s source', () => {
    assert({
      given: 'an HTTPS address with its site, date and capture instant',
      should: 'be accepted',
      actual: accepts(source),
      expected: true,
    });
  });

  test('what it refuses', () => {
    assert({
      given:
        'a plain-HTTP address, an undated string as a date, an extra field and an empty author',
      should: 'refuse each',
      actual: [
        accepts({ ...source, url: 'http://example.org/report' }),
        accepts({ ...source, publishedOn: 'last week' }),
        accepts({ ...source, note: 'x' }),
        accepts({ ...source, author: '' }),
      ],
      expected: [false, false, false, false],
    });
  });
});
