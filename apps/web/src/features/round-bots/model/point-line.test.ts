import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { oneSentence, pointLineWords } from './point-line';

setupRitewayBun();

describe('oneSentence (BOTI-3, BOTI-4)', () => {
  test('a line is one sentence within its words', () => {
    assert({
      given: 'a question followed by more',
      should: 'keep only the first sentence',
      actual: oneSentence(
        ' Is that not a contradiction? You said otherwise. ',
        15,
      ),
      expected: 'Is that not a contradiction?',
    });
    assert({
      given: 'a question longer than fifteen words',
      should: 'cut it at fifteen and keep its question mark',
      actual: oneSentence(
        'Would you not agree that every one of these examples you gave shows the very harm we named earlier?',
        pointLineWords['point-question'],
      ),
      expected:
        'Would you not agree that every one of these examples you gave shows the very?',
    });
    assert({
      given: 'a reply longer than twenty words ending on a comma',
      should: 'cut it at twenty, ending with a full stop',
      actual: oneSentence(
        'Thank you, and that is exactly why our case stands, because the harm you name is the harm we prevent, every single time.',
        pointLineWords['point-reply'],
      ),
      expected:
        'Thank you, and that is exactly why our case stands, because the harm you name is the harm we prevent.',
    });
    assert({
      given: 'nothing but space',
      should: 'have nothing to say',
      actual: oneSentence('   ', 15),
      expected: null,
    });
  });
});
