import type { SpeechPoints } from '@daisy/protocol/round-ballot-read';
import type { RoundView } from '@daisy/protocol/round-view';
import { speechName } from '../debate-room/vocabulary';

/**
 * The judge's lines for points of information (INTJ-11): each speech that
 * had any, by its name, with how many were offered and how many the speaker
 * took. Empty when the Round takes none or none were offered.
 */
export function speechPointLines(
  rules: Pick<RoundView['rules'], 'segments'>,
  points: readonly SpeechPoints[],
): readonly string[] {
  const count = (n: number, one: string, many: string) =>
    `${n} ${n === 1 ? one : many}`;
  return points.flatMap(({ sequence, offered, taken }) => {
    const segment = rules.segments[sequence];
    return segment === undefined
      ? []
      : [
          `${speechName(segment)}: ${count(offered, 'point offered', 'points offered')}, ${taken} taken`,
        ];
  });
}
