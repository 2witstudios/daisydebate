import { z } from 'zod';
import type { RoundFacts } from '../../round/round-reader';
import { refused, type Tool } from '../tool';

const input = z.strictObject({});

/** A Round's facts as text: what the motion is, who speaks when, what time is left. */
export const roundFactsText = (roundId: string, facts: RoundFacts): string =>
  [
    `Resolution: ${facts.resolution ?? 'not yet revealed'}`,
    `Format: ${facts.format}`,
    `The member’s seat: ${facts.seat ?? 'none'}`,
    'Speeches, in order:',
    ...facts.speeches.map(
      (speech) =>
        `  [${speech.key}] ${speech.label}, ${speech.speaker ?? 'shared'}, ${speech.minutes} min: ${speech.state}`,
    ),
    ...(facts.prepLeft.length > 0
      ? [
          `Prep time left: ${facts.prepLeft.map((one) => `${one.side} ${one.seconds}s`).join(', ')}`,
        ]
      : []),
    `What has been said: transcript:${roundId}`,
  ].join('\n');

/** The Round this conversation is opened in, as it stands now. */
export const readRound: Tool<z.infer<typeof input>> = {
  name: 'read_round',
  description:
    'Reads the Round this conversation is in as it stands right now: the resolution, the format, the member’s side and seat, every speech in order with which is live, and prep time left. It also gives the transcript’s reference. Use it when the round has moved on since you last looked.',
  input,
  effect: 'read',
  summary: () => 'Checking the round',
  async run(_input, { place, ports, principal }) {
    const outside = refused(
      'not-found',
      'This conversation is not in a Round, so there is no round to read.',
    );
    if (place.kind !== 'round') return outside;
    const facts = await ports.round.facts(principal, place.roundId);
    if (!facts) return outside;
    return {
      outcome: 'done',
      summary: 'Checked the round',
      text: roundFactsText(place.roundId, facts),
    };
  },
};
