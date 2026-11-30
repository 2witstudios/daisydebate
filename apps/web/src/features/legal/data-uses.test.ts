import { instantMs } from '@daisy/clock';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { retentionTargets } from '../../server/retention-targets.test-support';
import { dec251ContactsPolicy } from '../contacts/request-policy';
import {
  dataClassUses,
  processorUses,
  productFacts,
  retentionUses,
  servedDocuments,
  boundPeriods,
  periodPhrases,
  type DataUse,
} from './data-uses.test-support';

setupRitewayBun();

const DAY_MS = 86_400_000;
const countWord = (count: number) =>
  ['zero', 'one', 'two', 'three', 'four', 'five'][count] ?? String(count);

/** The first column of the table under a `## heading` of the record of processing. */
const rowNames = (markdown: string, heading: string): readonly string[] => {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  const lines = markdown
    .slice(start + 1)
    .split('\n')
    .slice(1);
  const end = lines.findIndex((line) => line.startsWith('## '));
  const rows = lines
    .slice(0, end === -1 ? undefined : end)
    .filter((line) => line.startsWith('|'))
    .map((line) => line.split('|')[1]?.trim() ?? '');
  // The header row, then the delimiter row.
  return rows.slice(2);
};

const compliance = await Bun.file(
  new URL('../../../../../docs/operations/compliance.md', import.meta.url),
).text();

type Section = {
  readonly id: string;
  readonly paragraphs: readonly string[];
};
const sectionText = (document: keyof typeof servedDocuments, id: string) =>
  (
    servedDocuments[document].sections.find(
      (section: Section) => section.id === id,
    )?.paragraphs ?? []
  ).join(' ');

/** Every disclosure's words that its section no longer says. */
const missingWords = (
  disclosures: readonly {
    readonly document: keyof typeof servedDocuments;
    readonly section: string;
    readonly words: readonly string[];
  }[],
) =>
  disclosures.flatMap(({ document, section, words }) =>
    words
      .filter((word) => !sectionText(document, section).includes(word))
      .map((word) => `${document}#${section}: ${word}`),
  );

/** A phrase as a whole token: "80 days" never matches inside "180 days". */
const wholePhrase = (phrase: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${phrase}(?![\\p{L}\\p{N}])`, 'u');

/** Whether any of the words spells a window of `windowMs`. */
const saysWindow = (words: readonly string[], windowMs: number | null) =>
  windowMs !== null &&
  periodPhrases(windowMs).some((phrase) =>
    words.some((each) => wholePhrase(phrase).test(each)),
  );

const usesMissingWords = (uses: Readonly<Record<string, DataUse>>) =>
  Object.values(uses).flatMap((use) =>
    use.kind === 'disclosed' ? missingWords(use.disclosures) : [],
  );

/** Each sweep target's window, read from the cutoff it hands its store. */
const measuredWindows = async () => {
  const now = '2026-06-01T00:00:00.000Z';
  const cutoffs = new Map<string, unknown>();
  let target = '';
  const database = new Proxy(
    {},
    {
      get:
        () =>
        async (...args: readonly unknown[]) => {
          cutoffs.set(target, args[0]);
          return 0;
        },
    },
  );
  const targets = retentionTargets({
    database,
    redis: { sweepOnlinePresence: async () => 0 },
  });
  for (const each of targets) {
    target = each.name;
    await each.purge({ now, limit: 1 });
  }
  const cutoffWindow = (cutoff: unknown): number | null => {
    const before =
      typeof cutoff === 'object' && cutoff !== null && 'before' in cutoff
        ? cutoff.before
        : null;
    return typeof before === 'string'
      ? instantMs(now) - instantMs(before)
      : null;
  };
  return {
    names: targets.map(({ name }) => name),
    windowMs: (name: string) => cutoffWindow(cutoffs.get(name)),
  };
};

describe('the legal register (LAUNCH-6.1)', () => {
  test('every data class of the record of processing is in the register', () => {
    const classes = rowNames(compliance, 'Data classes');
    assert({
      given: 'the Data classes table of docs/operations/compliance.md',
      should: 'name each class in the register, and the register nothing else',
      actual: {
        unmapped: classes.filter((name) => !(name in dataClassUses)),
        stale: Object.keys(dataClassUses).filter(
          (name) => !classes.includes(name),
        ),
      },
      expected: { unmapped: [], stale: [] },
    });
  });

  test('every processor of the record of processing is in the register', () => {
    const processors = rowNames(compliance, 'Processors');
    assert({
      given: 'the Processors table of docs/operations/compliance.md',
      should:
        'name each processor in the register, and the register nothing else',
      actual: {
        unmapped: processors.filter((name) => !(name in processorUses)),
        stale: Object.keys(processorUses).filter(
          (name) => !processors.includes(name),
        ),
      },
      expected: { unmapped: [], stale: [] },
    });
  });

  test('each disclosed data use is still said where the register says', () => {
    assert({
      given: 'every disclosed class, processor and product fact',
      should: 'find its words in its served section',
      actual: [
        ...usesMissingWords(dataClassUses),
        ...usesMissingWords(processorUses),
        ...missingWords(Object.values(productFacts).flat()),
      ],
      expected: [],
    });
  });

  test('every sweep target is in the register, with the window it states', async () => {
    const { names, windowMs: windowOf } = await measuredWindows();
    const stated = Object.entries(retentionUses).flatMap(([name, use]) =>
      use.kind === 'stated' ? [{ name, use }] : [],
    );
    assert({
      given: 'the targets the one retention sweep prunes',
      should:
        'map each target, and state each stated period as the target applies it',
      actual: {
        unmapped: names.filter((name) => !(name in retentionUses)),
        stale: Object.keys(retentionUses).filter(
          (name) => !names.includes(name),
        ),
        periods: stated
          .filter(
            ({ name, use }) =>
              !saysWindow(use.disclosure.words, windowOf(name)),
          )
          .map(
            ({ name, use }) =>
              `${name}: ${(() => {
                const measured = windowOf(name);
                return measured === null
                  ? 'no cutoff measured'
                  : `sweeps ${measured / DAY_MS} days`;
              })()}, says "${use.disclosure.words.join('; ')}"`,
          ),
        words: missingWords(
          Object.values(retentionUses).flatMap((use) =>
            use.kind === 'internal' ? [] : [use.disclosure],
          ),
        ),
      },
      expected: { unmapped: [], stale: [], periods: [], words: [] },
    });
  });

  test('a stated period that drifts from the sweep fails', async () => {
    const { windowMs } = await measuredWindows();
    const watchHistory = retentionUses['retention.watch_history'];
    const words =
      watchHistory?.kind === 'stated' ? watchHistory.disclosure.words : [];
    assert({
      given:
        'watch history, which the notice says is kept for one year, against its own window and a 180-day one; then 180 days against 80',
      should: 'pass only for the window the sweep applies',
      actual: [
        saysWindow(words, windowMs('retention.watch_history')),
        saysWindow(words, 180 * DAY_MS),
        saysWindow(['deleted after 180 days'], 80 * DAY_MS),
        saysWindow(['deleted after 180 days'], 180 * DAY_MS),
      ],
      expected: [true, false, false, true],
    });
  });

  test('a period the code owns as a named value is the one the words state', () => {
    const owned = [
      ...Object.entries(retentionUses).flatMap(([name, use]) =>
        use.kind === 'own-expiry' ? [{ name, ...use }] : [],
      ),
      ...Object.entries(boundPeriods).map(([name, period]) => ({
        name,
        ...period,
      })),
    ];
    assert({
      given:
        'each own-expiry target and each bound period, with the owning code’s value',
      should: 'find that value spelled in the words it points at',
      actual: owned
        .filter(
          ({ windowMs, disclosure }) => !saysWindow(disclosure.words, windowMs),
        )
        .map(({ name, windowMs }) => `${name}: owns ${windowMs} ms`),
      expected: [],
    });
    assert({
      given: 'the words for bound periods',
      should: 'still be served where they point',
      actual: missingWords(
        Object.values(boundPeriods).map(({ disclosure }) => disclosure),
      ),
      expected: [],
    });
    assert({
      given: `DEC-251's ${dec251ContactsPolicy.requests.declinesToBlock} declines to block a requester`,
      should:
        'be the count the decline sentence states (a CONTACTS_POLICY override can only tighten it, and no committed config sets one)',
      actual: sectionText('privacy', 'how-long').includes(
        `if you decline the same person ${countWord(dec251ContactsPolicy.requests.declinesToBlock)} times`,
      ),
      expected: true,
    });
    assert({
      given: 'a challenge that stands two minutes, then ten',
      should: 'match only the two the notice states',
      actual: [
        saysWindow(['its two minutes are up'], 120_000),
        saysWindow(['its two minutes are up'], 600_000),
      ],
      expected: [true, false],
    });
  });
});
