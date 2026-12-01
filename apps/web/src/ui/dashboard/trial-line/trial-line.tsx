import { assertNever } from '@daisy/protocol/assert-never';
import type {
  HomeTrialLine,
  TrialKind,
} from '../../../features/home/trial-line';
import { freeTrialKindsText } from '../../../features/pricing/free-trial-text';
import Link from 'next/link';

/** Each Home trial kind as the usage kind the trial's one wording names. */
const usageKind = {
  casualJudge: 'casual_ai_judge',
  roundAnalysis: 'round_analysis',
} as const satisfies Record<TrialKind, string>;

const lineClass = 'text-sm text-ink-muted';

/**
 * Home's one line on the free trial and Premium (ADR 0941): static state
 * in plain text, never an upgrade panel or a live announcement, since the
 * member has not reached for anything (ADR 0933). Nothing when there is
 * nothing true to say.
 */
export function TrialLine({ line }: { readonly line: HomeTrialLine }) {
  switch (line.kind) {
    case 'none':
      return null;
    case 'premium':
      return <p className={lineClass}>You have Premium.</p>;
    case 'trial':
      return (
        <p className={lineClass}>
          Free to try:{' '}
          {freeTrialKindsText(line.left.map((kind) => usageKind[kind]))}.
        </p>
      );
    case 'spent':
      return (
        <p className={lineClass}>
          You&rsquo;ve used your free trial.{' '}
          <Link href="/premium" className="font-strong text-ink underline">
            See Premium
          </Link>
        </p>
      );
    default:
      return assertNever(line);
  }
}
