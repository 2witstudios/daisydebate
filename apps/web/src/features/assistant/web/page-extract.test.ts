import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { normalizeDocumentHtml } from '../../documents/normalize-html';
import { joinLines } from '../../documents/document-lines';
import { extractPage } from './page-extract';

setupRitewayBun();

const article = `<!doctype html><html><head>
<title>Transit report | Example News</title>
<meta property="og:title" content="Transit cuts cost more than they save">
<meta property="og:site_name" content="Example News">
<meta name="author" content="A. Writer">
<meta property="article:published_time" content="2026-09-01T08:30:00Z">
<script>document.title = 'hijacked'</script>
<style>p { color: red }</style>
</head><body>
<nav><a href="/">Home</a></nav>
<header><h1>Example News</h1></header>
<article>
  <h1>Transit cuts cost more than they save</h1>
  <p class="lede" onclick="steal()">Ridership fell <b>12%</b> after the <a href="https://tracker.example/x">2025 cuts</a>.</p>
  <h4>What the study found</h4>
  <ul><li>Fewer riders<ul><li>Mostly off-peak</li></ul></li><li><i>Higher</i> costs per trip</li></ul>
  <blockquote><p>We lost the people who had no other way.</p></blockquote>
  <figure><img src="x.png"><figcaption>A bus</figcaption></figure>
  <form><input name="email"><button>Subscribe</button></form>
  <script>alert(1)</script>
</article>
<footer>© Example</footer>
</body></html>`;

describe('extractPage', () => {
  const page = extractPage(article, 'https://www.news.example/transit');

  test('what the page says', () => {
    assert({
      given:
        'an article with navigation, a form, a figure, scripts and attributes around it',
      should:
        'keep its headings, paragraphs, lists and quotation, with bold and italic and nothing else',
      actual: page.html,
      expected:
        '<h1>Transit cuts cost more than they save</h1>' +
        '<p>Ridership fell <strong>12%</strong> after the 2025 cuts.</p>' +
        '<h3>What the study found</h3>' +
        '<ul><li><p>Fewer riders</p></li><li><p>Mostly off-peak</p></li><li><p><em>Higher</em> costs per trip</p></li></ul>' +
        '<blockquote><p>We lost the people who had no other way.</p></blockquote>',
    });
  });

  test('the page’s own facts', () => {
    assert({
      given: 'a page that states its title, site, author and date',
      should: 'report them, the date as a day',
      actual: [
        page.title,
        page.site,
        page.author,
        page.publishedOn,
        page.truncated,
      ],
      expected: [
        'Transit cuts cost more than they save',
        'Example News',
        'A. Writer',
        '2026-09-01',
        false,
      ],
    });
  });

  test('it is a document', () => {
    const stored = normalizeDocumentHtml(page.html);
    assert({
      given: 'the extracted page',
      should:
        'pass the document schema unchanged, so it stores exactly as extracted',
      actual: stored.ok ? joinLines(stored.html) : stored.reason,
      expected: page.html,
    });
  });

  test('a page with nothing stated', () => {
    const bare = extractPage(
      'Just some words.\n\nAnd more.',
      'https://plain.example/a.txt',
    );
    assert({
      given: 'plain text with no markup or metadata',
      should:
        'read as a paragraph, titled and sited by its host, with no author or date',
      actual: [bare.html, bare.title, bare.site, bare.author, bare.publishedOn],
      expected: [
        '<p>Just some words. And more.</p>',
        'plain.example',
        'plain.example',
        null,
        null,
      ],
    });
  });

  test('a page longer than a document', () => {
    const long = extractPage(
      `<article>${'<p>word </p>'.repeat(30_000)}</article>`,
      'https://long.example/',
    );
    assert({
      given: 'a page of more text than a document holds',
      should:
        'cut it at a block, say so in its last line, and still fit a document',
      actual: [
        long.truncated,
        long.html.endsWith('longer than a document holds.]</em></p>'),
        normalizeDocumentHtml(long.html).ok,
      ],
      expected: [true, true, true],
    });
  });

  test('an author given as an address', () => {
    assert({
      given: 'author metadata that is a profile address',
      should: 'report no author',
      actual: extractPage(
        '<head><meta name="author" content="https://x.example/u/1"></head><p>x</p>',
        'https://a.example/',
      ).author,
      expected: null,
    });
  });
});
