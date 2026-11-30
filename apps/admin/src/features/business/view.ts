import { instantMs } from '@daisy/clock';
import {
  businessWindowDays,
  type BusinessActivation,
  type BusinessWindowDays,
  type Compared,
} from '@daisy/protocol/business-overview';

/**
 * The Business page's URL state and the words its numbers are shown in
 * (docs/operations/business-overview.md). Pure: the page renders what these return.
 */
const defaultDays: BusinessWindowDays = 28;

export function businessQuery(params: Readonly<Record<string, unknown>>): {
  readonly days: BusinessWindowDays;
} {
  const asked = typeof params.days === 'string' ? Number(params.days) : NaN;
  return {
    days: businessWindowDays.find((days) => days === asked) ?? defaultDays,
  };
}

export const businessHref = (days: BusinessWindowDays) =>
  `/business?days=${days}`;

/** A count with thousands separators, the same in every locale. */
export const countText = (value: number) =>
  String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** US cents as dollars: cents only when the amount has them. */
export function moneyText(minor: number) {
  const dollars = minor / 100;
  return Number.isInteger(dollars)
    ? `$${countText(dollars)}`
    : `$${countText(Math.floor(dollars))}.${String(minor % 100).padStart(2, '0')}`;
}

/** A share as a whole percent, or null when there is nothing to divide by. */
export const shareOf = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((part / whole) * 100) : null;

export const shareText = (part: number, whole: number) => {
  const share = shareOf(part, whole);
  return share === null ? '—' : `${share}%`;
};

/** Hours as the largest unit that reads plainly. */
export function durationText(hours: number | null) {
  if (hours === null) return '—';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 48) return `${Math.round(hours)} h`;
  return `${Math.round(hours / 24)} d`;
}

/** Hours from `since` to `now`, never negative. */
export const hoursSince = (since: string, now: string) =>
  Math.max(0, (instantMs(now) - instantMs(since)) / 3_600_000);

/** An instant as `2026-11-29 21:54`, in UTC. */
export const whenText = (iso: string) => iso.slice(0, 16).replace('T', ' ');

const months = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
/** A week's start as `Nov 23`. */
export const weekText = (iso: string) =>
  `${months[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;

/**
 * Below this many in the earlier window a percentage is noise, so the
 * change is shown as a plain difference.
 */
export const minimumBase = 5;

export type Change = {
  readonly direction: 'up' | 'down' | 'flat';
  /** `+25%`, `−3`, `no change`, or `new` when nothing came before. */
  readonly text: string;
  /** Whether the change is welcome, unwelcome or neither. */
  readonly tone: 'good' | 'bad' | 'neutral';
};

/**
 * How a measure moved against the window before. `better` says which
 * direction is welcome; a measure that is neither says `neither`.
 */
export function changeOf(
  { current, previous }: Compared,
  better: 'up' | 'down' | 'neither' = 'up',
): Change {
  const difference = current - previous;
  if (difference === 0)
    return { direction: 'flat', text: 'no change', tone: 'neutral' };
  const direction = difference > 0 ? 'up' : 'down';
  const sign = difference > 0 ? '+' : '−';
  const text =
    previous === 0
      ? 'new'
      : previous < minimumBase
        ? `${sign}${countText(Math.abs(difference))}`
        : `${sign}${Math.round((Math.abs(difference) / previous) * 100)}%`;
  const tone =
    better === 'neither' ? 'neutral' : direction === better ? 'good' : 'bad';
  return { direction, text, tone };
}

export type FunnelStep = {
  readonly key: keyof BusinessActivation;
  readonly label: string;
  readonly accounts: number;
  /** Percent of the cohort that reached this step; null for an empty cohort. */
  readonly ofCohort: number | null;
  /** Accounts that reached the step before but not this one. */
  readonly lost: number;
};

const funnelLabels: readonly (readonly [keyof BusinessActivation, string])[] = [
  ['signedUp', 'Signed up'],
  ['claimedUsername', 'Claimed a username'],
  ['approved', 'Approved for the beta'],
  ['onboarded', 'Finished onboarding'],
  ['seated', 'Took a seat in a Round'],
  ['completedRound', 'Completed a Round'],
  ['completedSecondRound', 'Completed a second Round'],
];

/** The activation funnel, each step against the cohort and the step before. */
export function funnelOf(activation: BusinessActivation): FunnelStep[] {
  return funnelLabels.map(([key, label], index) => {
    const before = funnelLabels[index - 1];
    return {
      key,
      label,
      accounts: activation[key],
      ofCohort: shareOf(activation[key], activation.signedUp),
      lost: before ? Math.max(0, activation[before[0]] - activation[key]) : 0,
    };
  });
}

/** The step that lost the most accounts and the one before it, or null. */
export function steepestDrop(steps: readonly FunnelStep[]): {
  readonly step: FunnelStep;
  readonly before: FunnelStep;
} | null {
  return steps.reduce<{ step: FunnelStep; before: FunnelStep } | null>(
    (steepest, step, index) => {
      const before = steps[index - 1];
      return before && step.lost > (steepest?.step.lost ?? 0)
        ? { step, before }
        : steepest;
    },
    null,
  );
}
