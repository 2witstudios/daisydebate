import type { DocumentProposal } from '../../features/documents/document-proposal';

/**
 * What a document manager lets something beside it do with the member's open
 * documents, without that thing knowing the manager: see which are open,
 * make sure what is typed is saved, apply a change to an open document, and
 * hear that the drive changed elsewhere. The manager offers this and imports
 * nothing of whoever uses it (ADR 0111).
 */
export type DocumentDesk = {
  /** The documents open in tabs. */
  readonly openIds: () => readonly string[];
  /** Resolves once what has been typed is saved, so stored text is the text on screen. */
  readonly settle: () => Promise<void>;
  /**
   * Applies a proposal to an open document as if it were typed: the editor
   * shows it and it is saved. False when the document is not open and loaded,
   * or its lines changed and the proposal is stale; nothing changes then.
   */
  readonly apply: (documentId: string, proposal: DocumentProposal) => boolean;
  /** The drive was changed from outside this manager: list it again. */
  readonly driveChanged: () => void;
};
