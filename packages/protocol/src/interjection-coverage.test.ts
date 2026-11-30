import { assert, setupRitewayBun, test } from 'riteway/bun';
import { askableAgainst } from './interjection-coverage';
import { fourTeams, judgeSeat, sideSeat } from './seats';

setupRitewayBun();

const rules = { sides: fourTeams };
const owner = sideSeat('opening_government');

test('who a point’s side or bench rule lets ask against the floor’s owner (INTJ-6, BOTI-4)', () => {
  assert({
    given: 'British Parliamentary benches, a point from the other bench',
    should: 'let the other bench ask and refuse the owner’s own bench',
    actual: {
      otherBench: askableAgainst(
        rules,
        { from: 'other-bench' },
        sideSeat('opening_opposition'),
        owner,
      ),
      sameBench: askableAgainst(
        rules,
        { from: 'other-bench' },
        sideSeat('closing_government'),
        owner,
      ),
    },
    expected: { otherBench: true, sameBench: false },
  });
  assert({
    given: 'a point from the other side',
    should: 'refuse only the owner’s own side, whatever its bench',
    actual: {
      sameBenchOtherSide: askableAgainst(
        rules,
        { from: 'other-side' },
        sideSeat('closing_government'),
        owner,
      ),
      ownSide: askableAgainst(
        rules,
        { from: 'other-side' },
        sideSeat('opening_government', 1),
        owner,
      ),
    },
    expected: { sameBenchOtherSide: true, ownSide: false },
  });
  assert({
    given: 'a seat with no side under a bench rule, and a judges’ kind',
    should: 'refuse the sideless seat and leave judges to their own rule',
    actual: {
      sideless: askableAgainst(
        rules,
        { from: 'other-bench' },
        judgeSeat(),
        owner,
      ),
      judges: askableAgainst(rules, { from: 'judges' }, judgeSeat(), owner),
    },
    expected: { sideless: false, judges: true },
  });
});
