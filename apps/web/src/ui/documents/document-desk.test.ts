import { assert, setupRitewayBun, test } from 'riteway/bun';
import { joinLines } from '../../features/documents/document-lines';
import { proposalOf } from '../../features/documents/document-proposal';
import { mountBrowserClient } from '../test-support/browser-client.test-support';
import type { DocumentDesk } from './document-desk';
import type * as Client from './document-desk.test-support';
import type { DocumentSync } from './document-sync';

setupRitewayBun();

const html = '<h1>Neg case</h1><p>Contention one.</p>';
const document = {
  id: 'deskdoc00000000000000001',
  title: 'Neg case',
  html,
  createdAt: '2026-10-05T18:00:00.000Z',
  updatedAt: '2026-10-05T18:00:00.000Z',
};

test('the desk applies a proposal as typing does, and refuses one that no longer fits', async () => {
  const { act, createElement, root, DeskHarness } = await mountBrowserClient<
    typeof Client
  >(Bun.resolveSync('./document-desk.test-support', import.meta.dir));
  const saved: string[] = [];
  const log: string[] = [];
  const sync = {
    change: (id: string, text: string) => saved.push(`${id}:${text}`),
    flush: async () => void log.push('flush'),
  } as unknown as DocumentSync;
  let desk: DocumentDesk | null = null;
  let shown: string | null = null;
  await act(async () =>
    root.render(
      createElement(DeskHarness, {
        document,
        sync,
        refresh: (folderIds: readonly (string | null)[]) =>
          log.push(`refresh:${folderIds.map(String).join(',')}`),
        onDesk: (given: DocumentDesk) => {
          desk = given;
        },
        onHtml: (text: string | null) => {
          shown = text;
        },
      }),
    ),
  );
  const held = desk as unknown as DocumentDesk;
  const roadmap = proposalOf(html, {
    start: 1,
    end: 0,
    content: '<p>Roadmap first.</p>',
  });
  let applied = false;
  await act(async () => {
    applied = held.apply(document.id, roadmap);
  });
  const afterApply = shown;
  let stale = true;
  await act(async () => {
    // A proposal made for a paragraph the document no longer holds.
    stale = held.apply(
      document.id,
      proposalOf('<h1>Neg case</h1><p>A paragraph since deleted.</p>', {
        start: 4,
        end: 6,
        content: '<p>Changed.</p>',
      }),
    );
  });
  await held.settle();
  held.driveChanged();
  assert({
    given:
      'an open document, a proposal made for it, then one made for a paragraph it no longer holds',
    should:
      'apply the first on screen and hand it to the sync to save, refuse the second, and settle and refresh through the manager',
    actual: {
      open: held.openIds(),
      applied,
      shown: afterApply === null ? null : joinLines(afterApply),
      saved,
      stale,
      unknown: held.apply('deskdoc00000000000000009', roadmap),
      log,
    },
    expected: {
      open: [document.id],
      applied: true,
      shown: '<p>Roadmap first.</p><h1>Neg case</h1><p>Contention one.</p>',
      saved: [
        `${document.id}:<p>Roadmap first.</p><h1>Neg case</h1><p>Contention one.</p>`,
      ],
      stale: false,
      unknown: false,
      // The harness's drive is unread, so there is no folder to list again.
      log: ['flush', 'refresh:'],
    },
  });
  await act(async () => root.unmount());
});
