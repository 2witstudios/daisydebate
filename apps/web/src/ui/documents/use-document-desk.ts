'use client';

import { useMemo, type Dispatch } from 'react';
import { systemClock } from '@daisy/clock';
import { joinLines } from '../../features/documents/document-lines';
import type { ManagerAction } from '../../features/documents/document-manager-state';
import { applyProposal } from '../../features/documents/document-proposal';
import {
  loadedDocuments,
  type OpenDocument,
} from '../../features/documents/open-documents';
import { useLatest } from '../edge/use-latest';
import type { DocumentDesk } from './document-desk';
import type { DocumentSync } from './document-sync';

/**
 * A manager's desk over its own state: one stable object that reads the
 * manager as it stands when asked. An applied proposal takes the same two
 * steps as typing does: the document changes on screen, and the change is
 * handed to the sync to save.
 */
export function useDocumentDesk({
  opened,
  openTabs,
  dispatch,
  sync,
  refresh,
}: {
  readonly opened: readonly OpenDocument[];
  readonly openTabs: readonly string[];
  readonly dispatch: Dispatch<ManagerAction>;
  readonly sync: DocumentSync | undefined;
  readonly refresh: () => void;
}): DocumentDesk {
  const now = useLatest({ opened, openTabs, dispatch, sync, refresh });
  return useMemo(
    () => ({
      openIds: () => now().openTabs,
      settle: async () => {
        await now().sync?.flush();
      },
      apply(documentId, proposal) {
        const held = now();
        const document = loadedDocuments(held.opened).find(
          (one) => one.id === documentId,
        );
        if (!document || !held.sync) return false;
        const outcome = applyProposal(document.html, proposal);
        if (!outcome.applied) return false;
        const html = joinLines(outcome.html);
        held.dispatch({
          type: 'doc/update',
          id: documentId,
          html,
          now: systemClock.now(),
        });
        held.sync.change(documentId, html);
        return true;
      },
      driveChanged: () => now().refresh(),
    }),
    [now],
  );
}
