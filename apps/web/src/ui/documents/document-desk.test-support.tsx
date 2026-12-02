'use client';

import { act, createElement, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import {
  initialManagerState,
  reduceManager,
} from '../../features/documents/document-manager-state';
import type { MemberDocument } from '../../features/documents/document';
import { loadedDocuments } from '../../features/documents/open-documents';
import type { DocumentDesk } from './document-desk';
import type { DocumentSync } from './document-sync';
import { useDocumentDesk } from './use-document-desk';

export { act, createElement, createRoot };

/**
 * A manager's state with one document open, its desk handed out on every
 * render, and the documents' current text reported back: the desk running
 * against the real manager reducer, as Prep and the round room run it.
 */
export function DeskHarness({
  document,
  sync,
  refresh,
  onDesk,
  onHtml,
}: {
  readonly document: MemberDocument;
  readonly sync: DocumentSync;
  readonly refresh: (folderIds: readonly (string | null)[]) => void;
  readonly onDesk: (desk: DocumentDesk) => void;
  readonly onHtml: (html: string | null) => void;
}) {
  const [state, dispatch] = useReducer(reduceManager, undefined, () =>
    [
      { type: 'doc/add', document } as const,
      { type: 'tabs/open', id: document.id } as const,
    ].reduce(reduceManager, initialManagerState()),
  );
  const desk = useDocumentDesk({
    opened: state.opened,
    openTabs: state.tabs.open,
    dispatch,
    sync,
    drive: state.drive,
    refresh,
  });
  onDesk(desk);
  onHtml(
    loadedDocuments(state.opened).find((one) => one.id === document.id)?.html ??
      null,
  );
  return null;
}
