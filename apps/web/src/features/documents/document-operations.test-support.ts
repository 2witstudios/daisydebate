import { fixedClock, fixedIds } from '@daisy/clock';
import type { DocumentRecord, DriveAdmission } from '@daisy/db/documents';
import { createAppError } from '@daisy/errors';
import {
  createDocumentOperations,
  type DocumentStore,
} from './document-operations';

export const NOW = '2026-10-05T18:00:00.000Z';

/** An admitted account, as the fence would read it. */
const admittedAccount = {
  member: true,
  erased: false,
  restricted: false,
  ageBand: 'adult',
  beta: { state: 'approved', revision: 1 },
} as unknown as Parameters<DriveAdmission>[0];

/** An in-memory store with the database adapter's semantics. */
const memoryStore = (seed: DocumentRecord[] = []) => {
  const documents = new Map(seed.map((d) => [d.id, d]));
  const owned = (id: string, ownerActorId: string) => {
    const found = documents.get(id);
    return found?.ownerActorId === ownerActorId ? found : undefined;
  };
  const refuseUnadmitted = (admits: DriveAdmission) => {
    if (!admits(admittedAccount)) throw createAppError('AUTHORIZATION');
  };
  const store: DocumentStore = {
    createDocument: async (input) => {
      refuseUnadmitted(input.admits);
      // The database stamps created_at/updated_at itself (ADR 0033 §3.2).
      const taken = [...documents.values()]
        .filter((d) => d.ownerActorId === input.ownerActorId)
        .map((d) => d.title);
      const record = {
        id: input.id,
        ownerActorId: input.ownerActorId,
        folderId: input.folderId,
        title: input.uniqueTitle(taken),
        html: input.html,
        revision: 1,
        source: null,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      };
      documents.set(record.id, record);
      return record;
    },
    savePage: async (input) => {
      refuseUnadmitted(input.admits);
      const held = [...documents.values()].find(
        (d) =>
          d.ownerActorId === input.ownerActorId &&
          d.source?.url === input.source.url,
      );
      if (held) return { record: held, alreadySaved: true };
      const record = {
        id: input.id,
        ownerActorId: input.ownerActorId,
        folderId: input.folderId,
        title: input.title,
        html: input.html,
        revision: 1,
        source: input.source,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      };
      documents.set(record.id, record);
      return { record, alreadySaved: false };
    },
    readDocuments: async ({ ownerActorId, ids }) =>
      ids.flatMap((id) => owned(id, ownerActorId) ?? []),
    recentDocuments: async ({ ownerActorId, limit }) =>
      [...documents.values()]
        .filter((d) => d.ownerActorId === ownerActorId)
        .sort(
          (a, b) =>
            b.updatedAt.getTime() - a.updatedAt.getTime() ||
            b.id.localeCompare(a.id),
        )
        .slice(0, limit)
        .map(({ id, title }) => ({ id, title })),
    listDriveEntries: async ({ ownerActorId, folderId, limit }) =>
      [...documents.values()]
        .filter(
          (d) => d.ownerActorId === ownerActorId && d.folderId === folderId,
        )
        .slice(0, limit)
        .map((d) => ({
          kind: 'document',
          id: d.id,
          title: d.title,
          folderId,
          saved: d.source !== null,
          updatedAt: d.updatedAt,
        })),
    listDocumentFolders: async () => [],
    // Every word of the prepared query must appear, as the index requires.
    searchDocuments: async ({ ownerActorId, query }) => {
      const words = [...query.matchAll(/([\p{L}\p{M}\p{N}]+):\*/gu)].map(
        (match) => match[1]!,
      );
      return [...documents.values()]
        .filter((d) => d.ownerActorId === ownerActorId)
        .filter((d) => {
          const text = `${d.title} ${d.html}`.toLowerCase();
          return words.every((word) => text.includes(word));
        })
        .map((d) => ({
          id: d.id,
          title: d.title,
          folderId: d.folderId,
          saved: d.source !== null,
          snippet: d.html.slice(0, 120),
        }));
    },
    saveDocument: async ({ id, ownerActorId, html, expectedRevision }) => {
      const found = owned(id, ownerActorId);
      if (!found) return { status: 'missing' };
      if (found.source !== null) return { status: 'read-only' };
      if (found.revision !== expectedRevision)
        return { status: 'conflict', revision: found.revision };
      documents.set(id, { ...found, html, revision: found.revision + 1 });
      return { status: 'saved', revision: found.revision + 1 };
    },
    renameDocument: async ({ id, ownerActorId, title }) => {
      const found = owned(id, ownerActorId);
      if (!found) return false;
      documents.set(id, { ...found, title });
      return true;
    },
    moveDocument: async ({ id, ownerActorId, folderId }) => {
      const found = owned(id, ownerActorId);
      if (!found) return false;
      documents.set(id, { ...found, folderId });
      return true;
    },
    deleteDocument: async ({ id, ownerActorId }) =>
      owned(id, ownerActorId) ? documents.delete(id) : false,
    createDocumentFolder: async () => {},
    renameDocumentFolder: async () => true,
    moveDocumentFolder: async () => {},
    countFolderDocuments: async () => 0,
    deleteDocumentFolder: async () => [],
  };
  return { store, documents };
};

export const stored = (
  overrides: Partial<DocumentRecord> = {},
): DocumentRecord => ({
  id: 'doc-1',
  ownerActorId: 'actor-me',
  folderId: null,
  title: 'Notes',
  html: '<p>a</p>',
  revision: 1,
  source: null,
  createdAt: new Date(NOW),
  updatedAt: new Date(NOW),
  ...overrides,
});

export const operationsOver = (
  seed: DocumentRecord[] = [],
  ids: readonly string[] = ['doc-new'],
) => {
  const { store, documents } = memoryStore(seed);
  const operations = createDocumentOperations({
    store,
    clock: fixedClock(NOW),
    ids: fixedIds(ids),
  });
  return { operations, documents };
};
