import type { RoundMediaGrants } from '@daisy/debate-engine';

/**
 * Whether a planned close takes away what the freshest checkpoint grants
 * (FAST-2). A close is planned from the snapshot the room was read with; the
 * Round may have moved since. One that would remove a source, or hearing,
 * the locked checkpoint still grants was planned from an older floor, so it
 * must not reach LiveKit after the newer one.
 */
export function closeContradicted(input: {
  /** What LiveKit holds for the seat now. */
  readonly current: RoundMediaGrants;
  /** What the close would set. */
  readonly planned: RoundMediaGrants;
  /** What the checkpoint locked at the write grants the seat. */
  readonly fresh: RoundMediaGrants;
}): boolean {
  const { current, planned, fresh } = input;
  const removes = current.publish.filter(
    (source) => !planned.publish.includes(source),
  );
  return (
    removes.some((source) => fresh.publish.includes(source)) ||
    (current.subscribe && !planned.subscribe && fresh.subscribe)
  );
}
