import type { RecordResult } from '@daisy/protocol/member-profile';
import type { BadgeTone } from '../components/badge/badge-class';

/** A completed Round's result for its debater, in words and a badge tone. */
export const recordResults: Readonly<
  Record<RecordResult, { readonly label: string; readonly tone: BadgeTone }>
> = {
  win: { label: 'Won', tone: 'accent' },
  loss: { label: 'Lost', tone: 'clay' },
  'no-ruling': { label: 'No ruling', tone: 'neutral' },
};
