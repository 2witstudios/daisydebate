/** The most one read returns. */
export const READ_LIMITS = { lines: 400, chars: 24_000 } as const;
/** The most one find returns. */
export const FIND_LIMIT = 50;

export type NumberedRead =
  | {
      readonly ok: true;
      readonly text: string;
      readonly start: number;
      readonly end: number;
      readonly total: number;
    }
  | { readonly ok: false; readonly total: number };

/**
 * Lines `start..end` (1-based, inclusive) as "n→line", stopping at the read
 * limits. `end` omitted reads to the limit. An empty resource reads as no
 * lines; a range outside the resource is refused.
 */
export function numbered(
  lines: readonly string[],
  start = 1,
  end?: number,
): NumberedRead {
  const total = lines.length;
  if (total === 0 && start === 1)
    return { ok: true, text: '', start: 1, end: 0, total };
  const last = Math.min(end ?? total, total);
  if (!Number.isInteger(start) || start < 1 || start > total || last < start)
    return { ok: false, total };
  const out: string[] = [];
  let chars = 0;
  for (let n = start; n <= last && out.length < READ_LIMITS.lines; n += 1) {
    const line = `${n}→${lines[n - 1]!}`;
    if (out.length > 0 && chars + line.length > READ_LIMITS.chars) break;
    chars += line.length + 1;
    out.push(line);
  }
  return {
    ok: true,
    text: out.join('\n'),
    start,
    end: start + out.length - 1,
    total,
  };
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export type FoundLine = { readonly line: number; readonly text: string };

/**
 * The lines whose visible words hold `text`: literal, case-insensitive, and
 * with `wholeWord` only where it stands as a word. The pattern is built from
 * escaped text, so nothing a model writes can be a costly expression.
 */
export function findLines(
  lines: readonly string[],
  search: {
    readonly text: string;
    readonly wholeWord: boolean;
    /** A line's visible words, for a resource whose lines carry markup. */
    readonly visible: (line: string) => string;
  },
): { readonly matches: readonly FoundLine[]; readonly total: number } {
  const needle = search.text.trim();
  if (needle === '') return { matches: [], total: 0 };
  const pattern = new RegExp(
    search.wholeWord
      ? `(?<![\\p{L}\\p{N}])${escaped(needle)}(?![\\p{L}\\p{N}])`
      : escaped(needle),
    'iu',
  );
  const all = lines.flatMap((line, index) =>
    pattern.test(search.visible(line)) ? [{ line: index + 1, text: line }] : [],
  );
  return { matches: all.slice(0, FIND_LIMIT), total: all.length };
}
