import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { tools, toolNames } from './registry';
import {
  desk,
  facts,
  id,
  NOW,
  ROUND,
  stored,
  textOf,
} from './tools.test-support';

setupRitewayBun();

const notes = () =>
  stored({
    id: id(1),
    title: 'Neg case',
    html: '<h1>Neg</h1><p>Costs rise.</p><p>Riders fall.</p>',
  });
// 1 <h1> 2 Neg 3 </h1> 4 <p> 5 Costs rise. 6 </p> 7 <p> 8 Riders fall. 9 </p>
const source = {
  url: 'https://news.example/transit',
  site: 'news.example',
  author: 'A. Writer',
  publishedOn: '2026-09-01',
  capturedAt: NOW,
};
const saved = () =>
  stored({
    id: id(2),
    title: 'Transit report',
    html: '<p>Ridership fell 12%.</p>',
    source,
  });
const theirs = () =>
  stored({ id: id(3), ownerActorId: 'actor-other', title: 'Theirs' });

describe('the registry', () => {
  test('every tool', () => {
    assert({
      given: 'the registry',
      should:
        'hold 17 tools, each under its own name with a description the model can act on',
      actual: [
        toolNames.length,
        toolNames.every((name) => tools[name].name === name),
        toolNames.filter((name) => tools[name].description.length < 80),
      ],
      expected: [17, true, []],
    });
  });

  test('effects', () => {
    const by = (effect: string) =>
      toolNames.filter((name) => tools[name].effect === effect);
    assert({
      given: 'each tool’s declared effect',
      should:
        'make one tool destructive, two external, and only body edits proposable',
      actual: [
        by('destructive'),
        by('external'),
        toolNames.filter((name) => {
          const tool = tools[name];
          return tool.effect === 'write' && tool.edits !== undefined;
        }),
      ],
      expected: [
        ['delete_document'],
        ['web_search', 'web_fetch'],
        ['replace_lines', 'insert_lines', 'paste'],
      ],
    });
  });
});

describe('reading tools', () => {
  test('list_drive and search_drive', async () => {
    const { call } = desk({ documents: [notes(), saved(), theirs()] });
    const listed = textOf(
      await call('list_drive', { folderId: null, after: null }),
    );
    const found = textOf(
      await call('search_drive', { words: 'ridership', page: 0 }),
    );
    const none = textOf(
      await call('search_drive', { words: 'zebra', page: 0 }),
    );
    assert({
      given:
        'a drive with a document and a saved page, and a stranger’s document',
      should: 'list and find only the member’s own, marking the saved page',
      actual: [
        listed,
        found.includes(`document:${id(2)}  Transit report  (saved web page)`),
        found.includes('Theirs'),
        none.startsWith('No document holds'),
      ],
      expected: [
        `document:${id(1)}  Neg case\ndocument:${id(2)}  Transit report  (saved web page)`,
        true,
        false,
        true,
      ],
    });
  });

  test('read', async () => {
    const { call, word } = desk({ documents: [notes(), saved(), theirs()] });
    const whole = textOf(
      await call('read', { ref: `document:${id(1)}`, start: 4, end: 6 }),
    );
    const page = textOf(
      await call('read', { ref: `document:${id(2)}`, start: 1, end: null }),
    );
    assert({
      given: 'a range of a document, and a saved page',
      should:
        'number the lines with the revision and total, and fence the page as outside text',
      actual: [
        whole,
        page.includes('<<<OUTSIDE TEXT: a saved web page'),
        page.includes('from news.example, published 2026-09-01'),
      ],
      expected: [
        `“Neg case” (document:${id(1)}), a document, revision 1, 9 lines. Lines 4 to 6:\n4→<p>\n5→Costs rise.\n6→</p>`,
        true,
        true,
      ],
    });
    assert({
      given:
        'a stranger’s document, a missing one, a bad reference and a range past the end',
      should: 'refuse each, the stranger’s exactly as if it did not exist',
      actual: [
        await word('read', { ref: `document:${id(3)}`, start: 1, end: null }),
        await word('read', { ref: `document:${id(9)}`, start: 1, end: null }),
        await word('read', { ref: 'file:///etc/passwd', start: 1, end: null }),
        await word('read', { ref: `document:${id(1)}`, start: 40, end: null }),
      ],
      expected: ['not-found', 'not-found', 'invalid', 'range'],
    });
  });

  test('find', async () => {
    const { call } = desk({ documents: [notes()] });
    const hit = textOf(
      await call('find', {
        ref: `document:${id(1)}`,
        text: 'riders',
        wholeWord: false,
      }),
    );
    const whole = textOf(
      await call('find', {
        ref: `document:${id(1)}`,
        text: 'rider',
        wholeWord: true,
      }),
    );
    assert({
      given:
        'words that appear once, and a part of a word searched as a whole word',
      should: 'give the line with its neighbours, and nothing for the part',
      actual: [
        hit.split('\n').slice(1),
        whole.endsWith('Those words do not appear in it.'),
      ],
      expected: [['7→<p>', '8→Riders fall.', '9→</p>'], true],
    });
  });

  test('a Round', async () => {
    const inRound = desk({ place: { kind: 'round', roundId: ROUND } });
    const said = textOf(
      await inRound.call('read', {
        ref: `transcript:${ROUND}`,
        start: 1,
        end: null,
      }),
    );
    const round = textOf(await inRound.call('read_round', {}));
    const prep = desk();
    assert({
      given: 'the Round a conversation is in',
      should:
        'give its facts and its transcript by seat, fenced, with the unfinished speech called out',
      actual: [
        round.includes(`Resolution: ${facts.resolution}`),
        round.includes('[NC] Negative constructive, Negative, 7 min: live'),
        round.includes(`transcript:${ROUND}`),
        said.includes('2→[AC] Affirmative: The Jones study shows 12 percent.'),
        said.includes('…(still speaking)'),
        said.includes('<<<OUTSIDE TEXT: the transcript of this Round'),
        said.includes('Speech NC is not fully captured'),
      ],
      expected: [true, true, true, true, true, true, true],
    });
    assert({
      given:
        'the same reads from Prep, and another Round’s transcript from this Round',
      should: 'refuse each: a conversation reads only its own Round',
      actual: [
        await prep.word('read_round', {}),
        await prep.word('read', {
          ref: `transcript:${ROUND}`,
          start: 1,
          end: null,
        }),
        await inRound.word('read', {
          ref: `transcript:${id(7)}`,
          start: 1,
          end: null,
        }),
      ],
      expected: ['not-found', 'not-found', 'not-found'],
    });
  });
});

describe('writing tools', () => {
  test('create, rename and move', async () => {
    const { call, word, documents } = desk();
    const created = await call('create_document', {
      title: 'Aff case',
      folderId: null,
      content: '<h1>Aff</h1><p>Value: justice.</p>',
    });
    const [document] = [...documents.values()];
    assert({
      given: 'a new document with a title and content',
      should: 'store it and say where it is',
      actual: [
        created.outcome === 'done' && created.changed,
        document?.title,
        textOf(created).includes(`document:${document?.id}`),
        await word('rename', {
          kind: 'document',
          id: document!.id,
          title: 'Aff case v2',
        }),
        documents.get(document!.id)?.title,
        await word('move_document', {
          documentId: document!.id,
          folderId: null,
        }),
        await word('rename', { kind: 'document', id: id(9), title: 'x' }),
        await word('create_document', {
          title: 'Bad',
          folderId: null,
          content: 'no tags here',
        }),
      ],
      expected: [
        { change: 'created', documentId: document?.id },
        'Aff case',
        true,
        'done',
        'Aff case v2',
        'done',
        'not-found',
        'invalid',
      ],
    });
  });

  test('replace_lines and insert_lines', async () => {
    const { word, html } = desk({ documents: [notes(), saved()] });
    const edit = { documentId: id(1), expectedTotalLines: 9 };
    assert({
      given:
        'a replacement of one paragraph, then an insertion at the top quoting the new line count',
      should: 'save both',
      actual: [
        await word('replace_lines', {
          ...edit,
          start: 4,
          end: 6,
          content: '<p>Costs <strong>double</strong>.</p>',
        }),
        await word('insert_lines', {
          documentId: id(1),
          afterLine: 0,
          content: '<p>Roadmap</p>',
          expectedTotalLines: 9,
        }),
        html(id(1)),
      ],
      expected: [
        'done',
        'done',
        '<p>Roadmap</p><h1>Neg</h1><p>Costs <strong>double</strong>.</p><p>Riders fall.</p>',
      ],
    });
    assert({
      given:
        'a stale line count, lines past the end, a saved page and a missing document',
      should: 'refuse each and change nothing',
      actual: [
        await word('replace_lines', {
          ...edit,
          start: 1,
          end: 3,
          content: '<h1>X</h1>',
        }),
        await word('replace_lines', {
          ...edit,
          expectedTotalLines: 12,
          start: 40,
          end: 41,
          content: '',
        }),
        await word('replace_lines', {
          documentId: id(2),
          start: 1,
          end: 3,
          content: '',
          expectedTotalLines: 3,
        }),
        await word('insert_lines', {
          documentId: id(9),
          afterLine: 0,
          content: '<p>x</p>',
          expectedTotalLines: 0,
        }),
        html(id(1)),
      ],
      expected: [
        'stale',
        'range',
        'read-only',
        'not-found',
        '<p>Roadmap</p><h1>Neg</h1><p>Costs <strong>double</strong>.</p><p>Riders fall.</p>',
      ],
    });
  });

  test('words with no blocks', async () => {
    const { word, html } = desk({ documents: [notes()] });
    assert({
      given: 'plain words inserted into a document',
      should:
        'store them as a paragraph, since the document schema reads them as one',
      actual: [
        await word('insert_lines', {
          documentId: id(1),
          afterLine: 9,
          content: 'just words',
          expectedTotalLines: 9,
        }),
        html(id(1))?.endsWith('<p>just words</p>'),
      ],
      expected: ['done', true],
    });
  });

  test('an edit as a proposal', async () => {
    const { context } = desk({ documents: [notes()] });
    const tool = tools.replace_lines;
    const proposed =
      tool.effect === 'write' && tool.edits
        ? await tool.edits.propose(
            tool.input.parse({
              documentId: id(1),
              start: 4,
              end: 6,
              content: '<p>New.</p>',
              expectedTotalLines: 9,
            }),
            context(),
          )
        : null;
    assert({
      given: 'the same edit asked for as a proposal',
      should: 'name the stored lines it removes and adds, and save nothing',
      actual: proposed,
      expected: {
        outcome: 'proposed',
        documentId: id(1),
        title: 'Neg case',
        proposal: {
          start: 4,
          removed: ['<p>', 'Costs rise.', '</p>'],
          added: ['<p>', 'New.', '</p>'],
          before: '</h1>',
        },
      },
    });
  });

  test('delete_document', async () => {
    const { call, context, documents } = desk({ documents: [notes()] });
    const tool = tools.delete_document;
    const asked =
      tool.effect === 'destructive'
        ? await tool.confirm(tool.input.parse({ documentId: id(1) }), context())
        : null;
    const stillThere = documents.has(id(1));
    await call('delete_document', { documentId: id(1) });
    assert({
      given: 'a delete: what the member is asked, then the delete itself',
      should: 'name the document in the question, and remove it only when run',
      actual: [asked, stillThere, documents.has(id(1))],
      expected: [{ summary: 'Delete “Neg case” for good' }, true, false],
    });
  });
});

describe('copy and paste', () => {
  test('a quotation with its source', async () => {
    const { call, word, html, conversation } = desk({
      documents: [notes(), saved()],
    });
    await call('copy', { ref: `document:${id(2)}`, start: 1, end: 3 });
    const clipId = conversation().clips[0]!.id;
    const pasted = await word('paste', {
      clipId,
      documentId: id(1),
      afterLine: 9,
      expectedTotalLines: 9,
      cite: true,
    });
    assert({
      given: 'lines copied from a saved page and pasted with a citation',
      should:
        'land the stored lines byte for byte, followed by a source line built from the page’s facts',
      actual: [pasted, html(id(1))],
      expected: [
        'done',
        '<h1>Neg</h1><p>Costs rise.</p><p>Riders fall.</p><p>Ridership fell 12%.</p>' +
          '<p><em>Source: A. Writer, “Transit report”, news.example, 2026-09-01, https://news.example/transit, accessed 2026-10-05</em></p>',
      ],
    });
  });

  test('a clip from a document, and from a transcript', async () => {
    const { call, html, conversation } = desk({
      documents: [notes()],
      place: { kind: 'round', roundId: ROUND },
    });
    await call('copy', { ref: `document:${id(1)}`, start: 7, end: 9 });
    await call('copy', { ref: `transcript:${ROUND}`, start: 2, end: 2 });
    const [fromDocument, fromTranscript] = conversation().clips;
    await call('paste', {
      clipId: fromDocument!.id,
      documentId: id(1),
      afterLine: 3,
      expectedTotalLines: 9,
      cite: true,
    });
    await call('paste', {
      clipId: fromTranscript!.id,
      documentId: id(1),
      afterLine: 0,
      expectedTotalLines: 12,
      cite: true,
    });
    assert({
      given:
        'a clip of the member’s own lines and a clip of a spoken line, both pasted with cite',
      should:
        'paste each with no citation, the spoken line as an escaped paragraph',
      actual: html(id(1)),
      expected:
        '<p>[AC] Affirmative: The Jones study shows 12 percent.</p>' +
        '<h1>Neg</h1><p>Riders fall.</p><p>Costs rise.</p><p>Riders fall.</p>',
    });
  });

  test('what cannot be copied or pasted', async () => {
    const { call, word, conversation } = desk({
      documents: [notes(), saved()],
    });
    await call('web_fetch', { url: 'https://news.example/transit' });
    const fetchedId = conversation().fetched[0]!.id;
    assert({
      given:
        'a fetched page that is not saved, lines past the end, a clip that does not exist and a paste into a saved page',
      should: 'refuse each',
      actual: [
        await word('copy', { ref: `fetched:${fetchedId}`, start: 1, end: 2 }),
        await word('copy', { ref: `document:${id(1)}`, start: 8, end: 30 }),
        await word('paste', {
          clipId: id(8),
          documentId: id(1),
          afterLine: 0,
          expectedTotalLines: 9,
          cite: false,
        }),
      ],
      expected: ['not-saved', 'range', 'not-found'],
    });
  });
});

describe('web tools', () => {
  test('search, fetch, save, then quote', async () => {
    const { call, word, documents, conversation, html } = desk({
      documents: [notes()],
    });
    const searched = await call('web_search', {
      query: 'transit cuts',
      recencyDays: null,
    });
    const seen = conversation().seenUrls;
    const fetched = await call('web_fetch', {
      url: 'https://news.example/transit',
    });
    const fetchedId = conversation().fetched[0]!.id;
    const first = await word('save_page', { fetchedId, folderId: null });
    const page = [...documents.values()].find(
      (document) => document.source !== null,
    );
    await call('copy', { ref: `document:${page!.id}`, start: 4, end: 6 });
    await call('paste', {
      clipId: conversation().clips[0]!.id,
      documentId: id(1),
      afterLine: 9,
      expectedTotalLines: 9,
      cite: true,
    });
    assert({
      given:
        'a search, a fetch of its result, a save, and a quotation pasted from the saved page',
      should:
        'remember the address, hold the page until it is saved, store its source, and cite it from those facts',
      actual: {
        seen,
        searched: textOf(searched).includes(
          '<<<OUTSIDE TEXT: web search results',
        ),
        fetched: textOf(fetched).startsWith(
          `Fetched “Transit report” as fetched:${fetchedId}: news.example, by A. Writer, published 2026-09-01, 6 lines. Not saved.`,
        ),
        first,
        heldAfterSave: conversation().fetched.length,
        source: page?.source,
        quoted: html(id(1))?.endsWith(
          '<p>Ridership fell 12%.</p><p><em>Source: A. Writer, “Transit report”, news.example, 2026-09-01, https://news.example/transit, accessed 2026-10-05</em></p>',
        ),
      },
      expected: {
        seen: ['https://news.example/transit'],
        searched: true,
        fetched: true,
        first: 'done',
        heldAfterSave: 0,
        source: {
          url: 'https://news.example/transit',
          site: 'news.example',
          author: 'A. Writer',
          publishedOn: '2026-09-01',
          capturedAt: NOW,
        },
        quoted: true,
      },
    });
  });

  test('refusals', async () => {
    const { word } = desk();
    const offline = desk({ web: null });
    assert({
      given:
        'an unreachable page, a fetched id that is not held, and a place with no web',
      should: 'refuse each',
      actual: [
        await word('web_fetch', { url: 'https://gone.example/' }),
        await word('save_page', { fetchedId: id(5), folderId: null }),
        await offline.word('web_search', {
          query: 'transit',
          recencyDays: null,
        }),
        await offline.word('web_fetch', {
          url: 'https://news.example/transit',
        }),
      ],
      expected: ['not-found', 'not-found', 'unavailable', 'unavailable'],
    });
  });
});
