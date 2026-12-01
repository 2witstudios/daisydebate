export type ClockUrgency = 'normal' | 'low' | 'critical' | 'over';

export function clockUrgency(remainingMs: number): ClockUrgency {
  if (remainingMs <= 0) return 'over';
  if (remainingMs <= 15_000) return 'critical';
  if (remainingMs <= 60_000) return 'low';
  return 'normal';
}

const markOf = (remainingMs: number): string | null => {
  if (remainingMs <= 0) return 'time';
  if (remainingMs <= 30_000) return '30 seconds left';
  if (remainingMs <= 60_000) return '1 minute left';
  return null;
};

/**
 * What a screen reader hears as a clock crosses a mark, naming the clock
 * (LAUNCH-12.4); null before the first mark. The words hold between marks,
 * so a polite region reading them speaks once per mark, never each second.
 */
export function clockMilestone(
  label: string,
  remainingMs: number,
): string | null {
  const mark = markOf(remainingMs);
  return mark === null ? null : `${label}: ${mark}`;
}
