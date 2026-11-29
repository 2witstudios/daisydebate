import type { SpeechPoints } from '@daisy/protocol/round-ballot-read';
import type { RoundView } from '@daisy/protocol/round-view';
import { speechPointLines } from '../../../features/judge/speech-points';
import {
  ballotHeadingClass,
  ballotSectionClass,
} from '../../ballot/ballot-class';

/** Each speech's points of information, offered and taken, for the judge (INTJ-11). */
export function BallotPoints({
  rules,
  points,
}: {
  readonly rules: RoundView['rules'];
  readonly points: readonly SpeechPoints[];
}) {
  const lines = speechPointLines(rules, points);
  if (lines.length === 0) return null;
  return (
    <section aria-labelledby="ballot-points" className={ballotSectionClass}>
      <h2 id="ballot-points" className={ballotHeadingClass}>
        Points of information
      </h2>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-base">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}
