/** One result of a web search. */
export type WebSearchResult = {
  readonly title: string;
  readonly url: string;
  readonly site: string;
  /** The page's date as the search service states it (YYYY-MM-DD), when it does. */
  readonly publishedOn: string | null;
  readonly snippet: string;
};

/** A page as fetched and reduced to the document's own blocks. */
export type FetchedDocument = {
  readonly title: string;
  readonly html: string;
  readonly site: string;
  readonly author: string | null;
  readonly publishedOn: string | null;
  /** The body was cut to fit a document. */
  readonly truncated: boolean;
};

export type PageFetchFailure =
  'unreachable' | 'blocked' | 'not-a-page' | 'too-large';

/**
 * The web as the Assistant reaches it: a search service, and a guarded fetch
 * that turns one public page into a document. Both are vendors or the open
 * network, so both sit behind this port and are swapped without touching a tool.
 */
export type WebPorts = {
  readonly search: (input: {
    readonly query: string;
    readonly recencyDays: number | null;
    readonly signal: AbortSignal;
  }) => Promise<readonly WebSearchResult[]>;
  readonly fetchPage: (input: {
    readonly url: string;
    readonly signal: AbortSignal;
  }) => Promise<
    | { readonly ok: true; readonly page: FetchedDocument }
    | { readonly ok: false; readonly reason: PageFetchFailure }
  >;
};
