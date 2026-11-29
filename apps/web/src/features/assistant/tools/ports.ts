import type { DocumentOperations } from '../../documents/document-operations';
import type { RoundReader } from '../round/round-reader';
import type { WebPorts } from '../web/web';

/**
 * Everything a tool can reach. Each port is an existing feature's published
 * operations, called with the member's principal: the Assistant has no data
 * path of its own, so it can never do what its member cannot.
 */
export type ToolPorts = {
  readonly documents: Pick<
    DocumentOperations,
    | 'listDrive'
    | 'readDocuments'
    | 'search'
    | 'createDocument'
    | 'saveDocument'
    | 'savePage'
    | 'renameDocument'
    | 'moveDocument'
    | 'deleteDocument'
    | 'createFolder'
    | 'renameFolder'
  >;
  readonly round: RoundReader;
  /** Absent where the place has no web research, or no search service is set up. */
  readonly web: WebPorts | null;
};
