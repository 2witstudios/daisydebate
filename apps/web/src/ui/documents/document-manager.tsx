'use client';

import { useDeliver } from '../edge/use-answer';
import { useDocumentEvent } from '../edge/use-dom-events';
import { useFocusOnChange } from '../edge/use-focus';
import { useMediaChange } from '../edge/use-dom-events';
import { Announcement } from '../components/announcement/announcement';
import { Button } from '../components/button/button';
import { useCallback, useReducer, useRef, type ReactNode } from 'react';
import {
  initialManagerState,
  reduceManager,
} from '../../features/documents/document-manager-state';
import {
  emptyDrive,
  withPage,
  type DriveEntryView,
  type DriveCursor,
} from '../../features/documents/drive-tree';
import {
  loadedDocuments,
  openId as openDocumentId,
  openTitle,
} from '../../features/documents/open-documents';
import { cn } from '../cn';
import { Icon } from '../components/icon/icon';
import { CommandPalette, type PaletteChoice } from './command-palette';
import { DocumentPane } from './document-pane';
import type { DocumentDesk } from './document-desk';
import type { DocumentSync } from './document-sync';
import { useDocumentDesk } from './use-document-desk';
import { driveApi, type FolderRow, type RecentDocument } from './drive-api';
import { FileTree } from './file-tree';
import { RecoveredDrafts } from './recovered-drafts';
import { useDocumentSaving } from './use-document-saving';
import { useDocumentSync } from './use-document-sync';
import { useDrive } from './use-drive';
import { usePaletteShortcut } from './use-palette-shortcut';
import type { SaveState } from './document-pane';

/** What a page rendered on the server, so the tree is there before script runs. */
export type InitialDrive = {
  readonly entries: readonly DriveEntryView[];
  readonly next: DriveCursor | null;
  readonly folders: readonly FolderRow[];
  readonly recent: readonly RecentDocument[];
};

/** Where Files and the document become one pane at a time. */
const NARROW = '(width < 901px)';

/**
 * The document manager (ADR 0111): the member's tree, search, tabs and editor as
 * one thing. It fills the frame a page gives it and draws none of its own (ADR
 * 0113); it imports nothing from any place it opens.
 */
export function DocumentManager({
  principalId,
  initial = null,
  notice: pageNotice = null,
  openId = null,
  aside,
}: {
  readonly principalId: string;
  /** A document a link asked to open. */
  readonly openId?: string | null;
  readonly initial?: InitialDrive | null;
  readonly notice?: string | null;
  /**
   * Something a page puts beside the documents, given the desk over what is
   * open. The manager draws its column and knows nothing of what fills it.
   */
  readonly aside?: (desk: DocumentDesk) => ReactNode;
}) {
  const saving = useDocumentSaving(principalId);
  return (
    <ManagerWorkspace
      key={principalId}
      {...saving}
      initial={initial}
      pageNotice={pageNotice}
      openId={openId}
      {...(aside ? { aside } : {})}
    />
  );
}

/** A document manager over an owner its frame already holds, as a Round's end does. */
export function ManagerWorkspace({
  sync,
  notice,
  save,
  initial = null,
  pageNotice = null,
  openId = null,
  aside,
}: {
  readonly openId?: string | null;
  readonly aside?: (desk: DocumentDesk) => ReactNode;
  readonly sync: DocumentSync;
  readonly notice: string | null;
  readonly save: SaveState;
  readonly initial?: InitialDrive | null;
  readonly pageNotice?: string | null;
}) {
  const [state, dispatch] = useReducer(
    reduceManager,
    initial
      ? withPage(emptyDrive, null, { ...initial, first: true })
      : emptyDrive,
    initialManagerState,
  );
  const { problem } = useDocumentSync(sync, dispatch, state.tabs.open);
  const drive = useDrive({
    sync,
    opened: state.opened,
    dispatch,
    initialFolders: initial?.folders ?? [],
    ...(initial ? { initialRecent: initial.recent } : {}),
    listRoot: initial === null,
    showRecent: true,
    save,
  });
  const desk = useDocumentDesk({
    opened: state.opened,
    openTabs: state.tabs.open,
    dispatch,
    sync,
    drive: state.drive,
    refresh: drive.refresh,
  });
  usePaletteShortcut(dispatch);
  const workspace = useRef<HTMLElement>(null);
  const filesPane = useRef<HTMLDivElement>(null);
  const documentPane = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const movingFocus = useRef(false);
  const backToFiles = useRef<HTMLButtonElement>(null);
  const focusPane = useCallback((pane: 'files' | 'document') => {
    const target =
      pane === 'files'
        ? filesPane.current?.querySelector<HTMLButtonElement>('button')
        : backToFiles.current;
    // This handoff is not a new Files choice; only the person can cancel an
    // outstanding initial link fallback through the Files focus handler.
    movingFocus.current = true;
    try {
      target?.focus({ preventScroll: true });
    } finally {
      movingFocus.current = false;
    }
  }, []);
  useFocusOnChange(state.navigation, () => {
    if (state.navigation.focus !== null && window.matchMedia(NARROW).matches)
      focusPane(state.navigation.focus);
  });
  useDocumentEvent('focusin', (event) => {
    if (event.target === document.body) return;
    lastFocused.current = workspace.current?.contains(event.target as Node)
      ? (event.target as HTMLElement)
      : null;
  });
  useDocumentEvent('pointerdown', (event) => {
    if (!workspace.current?.contains(event.target as Node))
      lastFocused.current = null;
  });
  useMediaChange(NARROW, (narrow) => {
    if (!narrow) return;
    const visible = state.navigation.pane === 'document' ? 'document' : 'files';
    const hidden =
      visible === 'document' ? filesPane.current : documentPane.current;
    const active = document.activeElement;
    // A top-layer menu survives display:none and otherwise reappears in its
    // old step when Files returns. Close it before handing focus across.
    for (const popover of hidden?.querySelectorAll<HTMLElement>(
      ':popover-open',
    ) ?? [])
      popover.hidePopover();
    // CSS may already have blurred the hidden control to BODY before this
    // media-query event. Remember only focus this manager actually owned.
    if (
      hidden?.contains(active) ||
      (active === document.body &&
        lastFocused.current !== null &&
        hidden?.contains(lastFocused.current))
    )
      focusPane(visible);
  });
  const opened = useRef(false);
  // A linked document opens once the drive has started; before then an open does nothing.
  const linked = drive.ready ? openId : null;
  useDeliver(linked, (id) => {
    if (id === null || opened.current) return;
    opened.current = true;
    drive.open(id, 'your document', 'link');
  });
  const choose = (choice: PaletteChoice) => {
    dispatch({ type: 'palette/close' });
    if (choice.kind === 'open') drive.open(choice.documentId, choice.title);
    else if (choice.kind === 'new-folder') drive.createFolder(null);
    else drive.createDocument(null);
  };

  return (
    <section
      ref={workspace}
      aria-label="Your files"
      className="flex min-h-0 flex-1 flex-col"
    >
      {[...new Set([problem ?? notice, drive.problem, pageNotice])]
        .filter(Boolean)
        .map((message) => (
          <Announcement
            as="p"
            key={message}
            kind="problem"
            className="border-b border-border px-4 py-2 text-sm"
          >
            {message}
          </Announcement>
        ))}
      <RecoveredDrafts
        documents={loadedDocuments(state.opened)}
        sync={sync}
        saveRecovered={drive.saveRecovered}
        dispatch={dispatch}
      />
      <div className="flex min-h-0 flex-1">
        <div
          ref={filesPane}
          onFocusCapture={() => {
            if (!movingFocus.current) dispatch({ type: 'files/used' });
          }}
          onPointerDownCapture={() => dispatch({ type: 'files/used' })}
          onKeyDownCapture={() => dispatch({ type: 'files/used' })}
          className={cn(
            'flex w-drive shrink-0 flex-col border-r border-border bg-surface max-compact:w-full max-compact:border-r-0',
            state.navigation.pane === 'document' && 'max-compact:hidden',
          )}
        >
          <FileTree
            tree={state.drive}
            active={state.tabs.active}
            renaming={state.renaming}
            dispatch={dispatch}
            drive={drive}
            heading={{ title: 'Files' }}
          />
        </div>
        <div
          ref={documentPane}
          className={cn(
            'flex min-w-0 flex-1 flex-col bg-surface-raised',
            state.navigation.pane !== 'document' && 'max-compact:hidden',
          )}
        >
          <DocumentPane
            opened={state.opened}
            onRetry={drive.open}
            tabs={state.tabs}
            pages={state.pages}
            dispatch={dispatch}
            onEdit={sync.change}
            onNew={() => drive.createDocument(null)}
            onLastTabClosed={() => focusPane('files')}
            save={save}
            leading={
              <Button
                variant="icon"
                type="button"
                ref={backToFiles}
                aria-label="Back to Files"
                size="strip"
                className="border-r border-border compact:hidden"
                onClick={() => dispatch({ type: 'pane/files' })}
              >
                <Icon name="chevronLeft" size={16} />
              </Button>
            }
            empty={
              <p className="px-10 pt-6 text-sm text-ink-muted max-compact:px-4">
                Open a file, or press + to start one.
              </p>
            }
          />
        </div>
        {aside ? (
          <aside
            aria-label="Assistant"
            className="flex w-drive shrink-0 flex-col border-l border-border bg-surface max-compact:hidden"
          >
            {aside(desk)}
          </aside>
        ) : null}
      </div>
      <CommandPalette
        mode={state.palette}
        documents={state.opened.map((open) => ({
          id: openDocumentId(open),
          title: openTitle(open),
        }))}
        search={driveApi.search}
        onChoose={choose}
        onClose={() => dispatch({ type: 'palette/close' })}
      />
    </section>
  );
}
