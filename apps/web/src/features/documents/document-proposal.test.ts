import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { joinLines, linesOf } from './document-lines';
import { applyProposal, proposalOf } from './document-proposal';

setupRitewayBun();

const stored =
  '<h1>NR</h1><ul><li><p>overview</p></li><li><p>voters</p></li></ul>';
// 1 <h1> 2 NR 3 </h1> 4 <ul> 5 <li> 6 <p> 7 overview 8 </p> 9 </li> 10 <li> …
const replaceOverview = proposalOf(stored, {
  start: 5,
  end: 9,
  content: '<li><p>weigh first</p></li>',
});
const applied = (html: string, proposal = replaceOverview) => {
  const outcome = applyProposal(html, proposal);
  return outcome.applied ? joinLines(outcome.html) : 'stale';
};

describe('proposalOf', () => {
  test('a replacement', () => {
    assert({
      given: 'a line edit replacing one bullet',
      should: 'name the lines that go, the lines that come and the line before',
      actual: replaceOverview,
      expected: {
        start: 5,
        removed: ['<li>', '<p>', 'overview', '</p>', '</li>'],
        added: ['<li>', '<p>', 'weigh first', '</p>', '</li>'],
        before: '<ul>',
      },
    });
  });

  test('an insertion at the top', () => {
    assert({
      given: 'content inserted before line 1',
      should: 'remove nothing and follow no line',
      actual: proposalOf(stored, { start: 1, end: 0, content: '<p>x</p>' }),
      expected: {
        start: 1,
        removed: [],
        added: ['<p>', 'x', '</p>'],
        before: null,
      },
    });
  });
});

describe('applyProposal', () => {
  test('the document it was made for', () => {
    assert({
      given: 'the unchanged document',
      should: 'put the new lines where the old ones were',
      actual: applied(stored),
      expected:
        '<h1>NR</h1><ul><li><p>weigh first</p></li><li><p>voters</p></li></ul>',
    });
  });

  test('the editor spelling of the same document', () => {
    assert({
      given:
        'the same lines with an attribute and an entity spelled differently',
      should: 'still apply, since no word or tag changed',
      actual: applied(
        '<h1 dir="auto">NR</h1><ul><li><p>overview</p></li><li><p>voters</p></li></ul><p></p>',
      ).includes('weigh first'),
      expected: true,
    });
  });

  test('text typed above', () => {
    assert({
      given: 'a paragraph typed above, which moves the lines down',
      should: 'apply at the one place the lines still sit whole',
      actual: applied(`<p>typed</p>${stored}`),
      expected:
        '<p>typed</p><h1>NR</h1><ul><li><p>weigh first</p></li><li><p>voters</p></li></ul>',
    });
  });

  test('the lines changed', () => {
    assert({
      given:
        'a document whose bullet was reworded, and one where it was deleted',
      should: 'be stale and change nothing',
      actual: [
        applied(stored.replace('overview', 'overview, briefly')),
        applied('<h1>NR</h1><ul><li><p>voters</p></li></ul>'),
      ],
      expected: ['stale', 'stale'],
    });
  });

  test('two places it could go', () => {
    const twice = `${stored}${stored}`;
    assert({
      given:
        'a document where the lines sit whole in two places, neither at the named line',
      should: 'be stale: it never guesses',
      actual: applied(`<p>typed</p>${twice}`),
      expected: 'stale',
    });
  });

  test('an insertion', () => {
    const insert = proposalOf(stored, {
      start: 4,
      end: 3,
      content: '<p>note</p>',
    });
    assert({
      given:
        'an insertion after the heading, on the document and on a moved one',
      should: 'apply only where the line before it is still the heading end',
      actual: [
        applied(stored, insert),
        applied(`<p>typed</p>${stored}`, insert),
      ],
      expected: [
        '<h1>NR</h1><p>note</p><ul><li><p>overview</p></li><li><p>voters</p></li></ul>',
        'stale',
      ],
    });
  });

  test('a deletion', () => {
    assert({
      given: 'a proposal that only removes lines',
      should: 'take them out',
      actual: linesOf(
        applied(stored, proposalOf(stored, { start: 5, end: 9, content: '' })),
      ).length,
      expected: linesOf(stored).length - 5,
    });
  });
});
