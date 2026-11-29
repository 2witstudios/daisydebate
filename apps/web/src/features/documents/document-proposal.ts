import { blockText } from './document-edits';
import { breakLines, linesOf } from './document-lines';

/**
 * A change to an open document that its owner applies or discards. It names
 * stored lines: the lines that go, the lines that come, and the line just
 * before them, so it can be checked against the text it is applied to.
 */
export type DocumentProposal = {
  /** The 1-based line the change starts at. */
  readonly start: number;
  /** The lines the change takes out, as they were stored; empty for an insertion. */
  readonly removed: readonly string[];
  /** The lines the change puts in; empty for a deletion. */
  readonly added: readonly string[];
  /** The stored line just before `start`, or null at the top of the document. */
  readonly before: string | null;
};

export type ProposalOutcome =
  | { readonly applied: true; readonly html: string }
  /** The lines it names are no longer there: nothing changes. */
  | { readonly applied: false };

/**
 * A line as two texts read it the same: its tags by name and its visible
 * words. The editor and the server spell the same line slightly differently
 * (attribute order, entities, spacing), and neither spelling is a change.
 */
const lineKey = (line: string): string =>
  `${[...line.matchAll(/<(\/?[a-zA-Z][\w-]*)/g)].map((tag) => tag[1]!.toLowerCase()).join(',')}|${blockText(line)}`;

/** The proposal a line edit of `html` makes: lines `start..end` become `content`. */
export function proposalOf(
  html: string,
  edit: {
    readonly start: number;
    /** The last line replaced; `start - 1` inserts before `start`. */
    readonly end: number;
    readonly content: string;
  },
): DocumentProposal {
  const lines = linesOf(html);
  return {
    start: edit.start,
    removed: lines.slice(edit.start - 1, edit.end),
    added: edit.content === '' ? [] : linesOf(edit.content),
    before: lines[edit.start - 2] ?? null,
  };
}

/** Where the proposal's lines sit in `lines`, or -1 when they are not there. */
function locate(lines: readonly string[], proposal: DocumentProposal): number {
  const removed = proposal.removed.map(lineKey);
  const before = proposal.before === null ? null : lineKey(proposal.before);
  const sitsAt = (index: number) =>
    index >= 0 &&
    index + removed.length <= lines.length &&
    (before === null
      ? index === 0
      : index > 0 && lineKey(lines[index - 1]!) === before) &&
    removed.every((key, offset) => lineKey(lines[index + offset]!) === key);
  if (sitsAt(proposal.start - 1)) return proposal.start - 1;
  // Text typed above moves the lines without changing them: one other place
  // they sit whole is still the place. Two is a guess, and an insertion has
  // no lines of its own to recognise.
  if (removed.length === 0) return -1;
  const elsewhere = lines.flatMap((_line, index) =>
    sitsAt(index) ? [index] : [],
  );
  return elsewhere.length === 1 ? elsewhere[0]! : -1;
}

/**
 * Applies a proposal to the document as it stands now. It applies only where
 * the lines it removes still sit after the line it follows; otherwise nothing
 * changes and the proposal is stale. It never guesses a place.
 */
export function applyProposal(
  html: string,
  proposal: DocumentProposal,
): ProposalOutcome {
  const lines = linesOf(html);
  const at = locate(lines, proposal);
  if (at === -1) return { applied: false };
  return {
    applied: true,
    html: breakLines(
      [
        ...lines.slice(0, at),
        ...proposal.added,
        ...lines.slice(at + proposal.removed.length),
      ].join('\n'),
    ),
  };
}
