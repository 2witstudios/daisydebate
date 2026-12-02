import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { blockText } from './document-edits';

setupRitewayBun();

describe('blockText', () => {
  test('markup, entities and line breaks', () => {
    assert({
      given: 'a stored block with tags, entities and storage newlines',
      should: 'read as its visible text with whitespace collapsed',
      actual: blockText(
        '<li>\n<p>\n<strong>0:30</strong>  a &amp; b&#39;s<em>!</em>\n</p>\n</li>',
      ),
      expected: "0:30 a & b's!",
    });
  });
});
