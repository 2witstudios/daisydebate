import { assertNever } from '@daisy/protocol/assert-never';
import type {
  HomeTrialLine,
  TrialKind,
} from '../../../features/home/trial-line';
import { UpgradeLine } from '../../components/upgrade-panel/upgrade-panel';

/** Each kind of the free trial in words, with no count (PYL-10). */
const kindWords: Readonly<Record<TrialKind, string>> = {
  casualJudge: 'an AI-judged casual Round',
  roundAnalysis: 'a Round analysis',
};

const lineClass = 'text-sm text-ink-muted';

/**
 * Home's one line on the free trial and Premium (ADR 0941): a state, never
 * a second upgrade panel (ADR 0933 §3). Nothing when there is nothing true
 * to say.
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
          Free to try: {line.left.map((kind) => kindWords[kind]).join(' and ')}
          .
        </p>
      );
    case 'spent':
      return <UpgradeLine>You&rsquo;ve used your free trial.</UpgradeLine>;
    default:
      return assertNever(line);
  }
}
