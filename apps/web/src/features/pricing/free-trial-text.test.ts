import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  casualAiJudgeCostText,
  freeTrialKindsText,
  freeTrialLine,
  freeTrialText,
} from './free-trial-text';

setupRitewayBun();

test('the free trial in words comes from its one configuration (DEC-515)', () => {
  assert({
    given: 'the configured trial',
    should:
      'name one AI-judged casual Round and one Round analysis, never a bot',
    actual: [freeTrialText(), freeTrialLine()],
    expected: [
      'one AI-judged casual Round and one Round analysis',
      'One AI-judged casual Round and one Round analysis, to try them',
    ],
  });
  assert({
    given:
      'overruled trials: no AI judge and two analyses, one analysis alone, and nothing a page may name',
    should: 'say only what the trial holds, with the right pronoun, or nothing',
    actual: [
      freeTrialText({ ai_round: 1, casual_ai_judge: 0, round_analysis: 2 }),
      freeTrialLine({ ai_round: 1, casual_ai_judge: 0, round_analysis: 2 }),
      freeTrialLine({ ai_round: 0, casual_ai_judge: 0, round_analysis: 1 }),
      freeTrialText({ ai_round: 1, casual_ai_judge: 0, round_analysis: 0 }),
      freeTrialLine({ ai_round: 1, casual_ai_judge: 0, round_analysis: 0 }),
    ],
    expected: [
      'two Round analyses',
      'Two Round analyses, to try them',
      'One Round analysis, to try it',
      null,
      null,
    ],
  });
});

test('help says who pays for a casual AI judge, from the same trial', () => {
  assert({
    given: 'the configured trial, and one with no free AI judge',
    should: 'name the free first, then only Premium',
    actual: [
      casualAiJudgeCostText(),
      casualAiJudgeCostText({
        ai_round: 1,
        casual_ai_judge: 0,
        round_analysis: 1,
      }),
    ],
    expected: [
      'on casual rounds, an account’s first is free and the rest are part of Premium',
      'on casual rounds it is part of Premium',
    ],
  });
});

describe('freeTrialKindsText', () => {
  test('names the kinds left, in the trial’s own words, with no count', () => {
    assert({
      given: 'both kinds, only the analysis, and the kinds out of order',
      should: 'join them in one order with their articles',
      actual: [
        freeTrialKindsText(['casual_ai_judge', 'round_analysis']),
        freeTrialKindsText(['round_analysis']),
        freeTrialKindsText(['round_analysis', 'casual_ai_judge']),
      ],
      expected: [
        'an AI-judged casual Round and a Round analysis',
        'a Round analysis',
        'an AI-judged casual Round and a Round analysis',
      ],
    });
  });
});
