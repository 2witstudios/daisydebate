import { Window } from 'happy-dom';
import { escapeHtml } from '../../../lib/escape-html';
import type { FetchedDocument } from './web';

/** The most of a page that is kept, in UTF-8 bytes: under a document's limit, with room for a notice. */
const MAX_BYTES = 190_000;
/** The most elements kept: under what a document may hold (document-scan.ts). */
const MAX_ELEMENTS = 2_900;
const CUT_NOTICE =
  '<p><em>[Cut here: the page was longer than a document holds.]</em></p>';

/** Elements that are never part of what a page says. */
const SKIPPED = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'nav',
  'header',
  'footer',
  'aside',
  'form',
  'button',
  'input',
  'select',
  'textarea',
  'iframe',
  'svg',
  'canvas',
  'video',
  'audio',
  'figure',
  'dialog',
  'menu',
]);
const HEADINGS: Readonly<Record<string, string>> = {
  h1: 'h1',
  h2: 'h2',
  h3: 'h3',
  h4: 'h3',
  h5: 'h3',
  h6: 'h3',
};
const BOLD = new Set(['strong', 'b']);
const ITALIC = new Set(['em', 'i', 'cite']);
const BLOCKS = new Set([
  'p',
  'div',
  'section',
  'article',
  'main',
  'ul',
  'ol',
  'li',
  'blockquote',
  'table',
  'tr',
  'pre',
  'dl',
  'dt',
  'dd',
  'hr',
  ...Object.keys(HEADINGS),
]);

type Node = {
  readonly nodeType: number;
  readonly textContent: string | null;
  readonly childNodes: ArrayLike<Node>;
  readonly tagName?: string;
};
const nameOf = (node: Node) => (node.tagName ?? '').toLowerCase();
const children = (node: Node) => Array.from(node.childNodes);
const isElement = (node: Node) => node.nodeType === 1;
const isText = (node: Node) => node.nodeType === 3;
const collapse = (text: string) => text.replace(/\s+/g, ' ');

/** A node's words with only bold and italic kept, never a block inside. */
function inline(node: Node): string {
  if (isText(node)) return escapeHtml(collapse(node.textContent ?? ''));
  if (!isElement(node)) return '';
  const name = nameOf(node);
  if (SKIPPED.has(name)) return '';
  if (name === 'br') return ' ';
  const inner = children(node).map(inline).join('');
  if (inner.trim() === '') return inner;
  if (BOLD.has(name)) return `<strong>${inner}</strong>`;
  if (ITALIC.has(name)) return `<em>${inner}</em>`;
  return inner;
}

const paragraph = (text: string) => {
  const trimmed = text.trim();
  return trimmed === '' ? [] : [`<p>${trimmed}</p>`];
};

/** A list's items, each as one paragraph; a nested list's items follow their parent. */
function items(list: Node): string[] {
  return children(list)
    .filter((child) => isElement(child) && nameOf(child) === 'li')
    .flatMap((item) => {
      const own = children(item)
        .filter((child) => !['ul', 'ol'].includes(nameOf(child)))
        .map(inline)
        .join('')
        .trim();
      const nested = children(item)
        .filter((child) => ['ul', 'ol'].includes(nameOf(child)))
        .flatMap(items);
      return [...(own === '' ? [] : [`<li><p>${own}</p></li>`]), ...nested];
    });
}

/** The blocks a node holds, in the document's own block set. */
function blocks(node: Node): string[] {
  const out: string[] = [];
  let loose = '';
  const flush = () => {
    out.push(...paragraph(loose));
    loose = '';
  };
  for (const child of children(node)) {
    const name = nameOf(child);
    if (!isElement(child) || !BLOCKS.has(name)) {
      loose += inline(child);
      continue;
    }
    flush();
    if (name in HEADINGS) {
      const text = inline(child)
        .replace(/<\/?(?:strong|em)>/g, '')
        .trim();
      if (text !== '')
        out.push(`<${HEADINGS[name]}>${text}</${HEADINGS[name]}>`);
    } else if (
      name === 'p' ||
      name === 'pre' ||
      name === 'dt' ||
      name === 'dd'
    ) {
      out.push(...paragraph(inline(child)));
    } else if (name === 'ul' || name === 'ol') {
      const list = items(child);
      if (list.length > 0) out.push(`<${name}>${list.join('')}</${name}>`);
    } else if (name === 'blockquote') {
      const quoted = blocks(child).filter((block) => block.startsWith('<p>'));
      if (quoted.length > 0)
        out.push(`<blockquote>${quoted.join('')}</blockquote>`);
    } else if (name === 'tr') {
      out.push(
        ...paragraph(
          children(child)
            .map((cell) => inline(cell).trim())
            .filter(Boolean)
            .join(' | '),
        ),
      );
    } else if (name !== 'hr' && name !== 'li') {
      out.push(...blocks(child));
    }
  }
  flush();
  return out;
}

/** The blocks that fit a document, and whether any were left out. */
function fitted(all: readonly string[]) {
  const encoder = new TextEncoder();
  const kept: string[] = [];
  let size = 0;
  let elements = 0;
  for (const block of all) {
    size += encoder.encode(block).length;
    elements += block.match(/<[a-z]/g)?.length ?? 0;
    if (size > MAX_BYTES || elements > MAX_ELEMENTS)
      return { html: [...kept, CUT_NOTICE].join(''), truncated: true };
    kept.push(block);
  }
  return { html: kept.join(''), truncated: false };
}

const dateOf = (value: string | null | undefined): string | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec((value ?? '').trim());
  return match ? match[0] : null;
};

/**
 * A fetched page reduced to what it says, in the document's own blocks:
 * headings, paragraphs, lists and quotations, with bold and italic. Scripts,
 * navigation, forms, media and every attribute are dropped, so nothing of the
 * page's own behaviour or styling is stored. A page with no markup reads as
 * paragraphs. Its title, site, author and date come from the page's own
 * metadata when it states them.
 */
export function extractPage(body: string, url: string): FetchedDocument {
  const window = new Window({
    url: 'about:blank',
    settings: {
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableComputedStyleRendering: true,
      disableIframePageLoading: true,
    },
  });
  try {
    const document = window.document;
    document.write(body);
    const meta = (selector: string) =>
      document.querySelector(selector)?.getAttribute('content')?.trim() || null;
    const root =
      document.querySelector('article') ??
      document.querySelector('main') ??
      document.querySelector('[role="main"]') ??
      document.body;
    const host = new URL(url).hostname.replace(/^www\./, '');
    const author = meta('meta[name="author"]');
    const content = fitted(blocks(root));
    const text = collapse(
      document.querySelector('h1')?.textContent ?? '',
    ).trim();
    return {
      title: (
        meta('meta[property="og:title"]') ??
        (collapse(document.title).trim() || null) ??
        (text || null) ??
        host
      ).slice(0, 120),
      html: content.html === '' ? '<p></p>' : content.html,
      site: (meta('meta[property="og:site_name"]') ?? host).slice(0, 253),
      // An author given as an address names a profile page, not a person.
      author: author && !/^https?:/i.test(author) ? author.slice(0, 200) : null,
      publishedOn:
        dateOf(meta('meta[property="article:published_time"]')) ??
        dateOf(meta('meta[name="date"]')) ??
        dateOf(
          document.querySelector('time[datetime]')?.getAttribute('datetime'),
        ),
      truncated: content.truncated,
    };
  } finally {
    void window.happyDOM.close();
  }
}
