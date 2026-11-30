import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { legalMarkdown, legalRenderings } from './legal-markdown';

setupRitewayBun();

describe('docs/legal renderings (LAUNCH-6.5)', () => {
  test('each committed copy is the served text with its marks', async () => {
    const stale: string[] = [];
    for (const { file, source, document } of legalRenderings) {
      const committed = await Bun.file(
        new URL(`../../../docs/legal/${file}`, import.meta.url),
      ).text();
      if (committed !== legalMarkdown(document, source)) stale.push(file);
    }
    assert({
      given: 'docs/legal and the documents the app serves',
      should:
        'hold the same words (run bun run apps/web/scripts/legal-docs.ts after a change)',
      actual: stale,
      expected: [],
    });
  });

  test('a review mark sits after the sentence it names', () => {
    const rendered = legalMarkdown(
      {
        title: 'T',
        version: 'v',
        lede: 'L',
        sections: [
          {
            id: 's',
            heading: 'H',
            paragraphs: ['One fact here. Two.'],
            review: [{ who: 'owner', sentence: 'One fact', ask: 'Which?' }],
          },
        ],
      },
      'x.ts',
    );
    assert({
      given: 'a mark on the start of a sentence',
      should: 'render after that sentence ends, never inside it',
      actual: rendered.includes('One fact here. [OWNER: Which?] Two.'),
      expected: true,
    });
  });
});
