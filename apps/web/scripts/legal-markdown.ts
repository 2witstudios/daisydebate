import {
  contentPolicyDocument,
  contentWaiverDocument,
  youthContentWaiverDocument,
} from '../src/features/legal/agreements';
import {
  privacyDocument,
  termsDocument,
} from '../src/features/legal/documents';
import type {
  LegalDocument,
  ReviewMark,
} from '../src/features/legal/legal-document';

/**
 * The counsel-readable copy of each served document (LAUNCH-6.5):
 * `docs/legal/<file>` is this rendering, the served words with each review
 * mark beside its sentence. The served text is the one source; a test fails
 * when a committed copy differs, and `bun run apps/web/scripts/legal-docs.ts`
 * writes them again.
 */
export const legalRenderings: readonly {
  readonly file: string;
  readonly source: string;
  readonly document: LegalDocument;
}[] = [
  {
    file: 'privacy-policy.md',
    source: 'documents.ts',
    document: privacyDocument,
  },
  {
    file: 'terms-of-service.md',
    source: 'documents.ts',
    document: termsDocument,
  },
  {
    file: 'ranked-content-waiver.md',
    source: 'agreements.ts',
    document: contentWaiverDocument,
  },
  {
    file: 'youth-ranked-content-waiver.md',
    source: 'agreements.ts',
    document: youthContentWaiverDocument,
  },
  {
    file: 'ranked-content-policy.md',
    source: 'agreements.ts',
    document: contentPolicyDocument,
  },
];

const label = (mark: ReviewMark) =>
  `[${mark.who === 'counsel' ? 'COUNSEL' : 'OWNER'}: ${mark.ask}]`;

/** A paragraph with each of its marks after the end of the sentence it names. */
const marked = (paragraph: string, marks: readonly ReviewMark[]): string =>
  marks.reduce((text, mark) => {
    const at = text.indexOf(mark.sentence);
    if (at === -1) return text;
    const reach = at + mark.sentence.length;
    const stop = /[.:?!]$/.test(mark.sentence)
      ? reach
      : (() => {
          const next = text.slice(reach).search(/[.:?!](?:\s|$)/);
          return next === -1 ? text.length : reach + next + 1;
        })();
    return `${text.slice(0, stop)} ${label(mark)}${text.slice(stop)}`;
  }, paragraph);

/** A served document as markdown, its review marks beside their sentences. */
export const legalMarkdown = (
  document: LegalDocument,
  source: string,
): string =>
  [
    `# ${document.title}`,
    `Version \`${document.version}\`. Rendered from \`apps/web/src/features/legal/${source}\`, which the app serves; edit that, then run \`bun run apps/web/scripts/legal-docs.ts\`. A **[COUNSEL: …]** mark is a question for counsel and an **[OWNER: …]** mark a fact only the owner holds. Neither is served, and the counsel brief lists every one.`,
    document.lede,
    ...document.sections.flatMap((section) => [
      `## ${section.heading}`,
      ...section.paragraphs.map((paragraph) =>
        marked(
          paragraph,
          (section.review ?? []).filter((mark) =>
            paragraph.includes(mark.sentence),
          ),
        ),
      ),
    ]),
  ].join('\n\n') + '\n';
