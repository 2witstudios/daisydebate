/**
 * One read shared by every reader in a web process for a while: the online
 * set for a second (ADR 0103), since every browser re-reads after a ring and
 * they all need the same ids, and the count of listed members for a minute
 * (ISSUE-1595), the one people-list read whose cost follows the membership.
 * Concurrent callers share the read in flight. A failure is not kept.
 */
export function cachedScan<T>(
  read: () => Promise<T>,
  nowMs: () => number,
  ttlMs = 1_000,
) {
  let cached: {
    readonly at: number;
    readonly ids: Promise<T>;
  } | null = null;
  return () => {
    const now = nowMs();
    if (cached && now - cached.at < ttlMs) return cached.ids;
    const ids = read();
    const entry = { at: now, ids };
    cached = entry;
    ids.catch(() => {
      if (cached === entry) cached = null;
    });
    return ids;
  };
}
