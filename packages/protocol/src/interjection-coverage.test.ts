import { assert, setupRitewayBun, test } from 'riteway/bun';
import { askableAgainst, asksAlongside } from './interjection-coverage';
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

test('who asks alongside a seat: its own side, or its own bench under other-bench (BOTI-4)', () => {
  const speaker = (slot: number) => ({ kind: 'speaker' as const, slot });
  assert({
    given:
      'British Parliamentary under other-bench: the other team on its bench, the opposite bench, and itself',
    should: 'count only the other team on its own bench, never itself',
    actual: [
      asksAlongside(
        rules,
        { from: 'other-bench' },
        sideSeat('opening_opposition'),
        sideSeat('closing_opposition'),
      ),
      asksAlongside(
        rules,
        { from: 'other-bench' },
        sideSeat('opening_opposition'),
        sideSeat('closing_government'),
      ),
      asksAlongside(
        rules,
        { from: 'other-bench' },
        sideSeat('opening_opposition'),
        sideSeat('opening_opposition'),
      ),
    ],
    expected: [true, false, false],
  });
  assert({
    given: 'two seats of one side under other-side, and two unsided speakers',
    should: 'count the side’s partner, and give an unsided seat no ally at all',
    actual: [
      asksAlongside(
        rules,
        { from: 'other-side' },
        sideSeat('opening_opposition', 0),
        sideSeat('opening_opposition', 1),
      ),
      asksAlongside(rules, { from: 'other-side' }, speaker(0), speaker(1)),
    ],
    expected: [true, false],
  });
});
