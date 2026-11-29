import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { gate, toolEffects, type GateInput } from './gate';

setupRitewayBun();

const base: GateInput = {
  effect: 'read',
  proposable: false,
  targetOpen: false,
  url: null,
  seenUrls: ['https://seen.example/a'],
  externalUsed: 0,
  externalBudget: 2,
};
const decide = (input: Partial<GateInput>) => {
  const decision = gate({ ...base, ...input });
  return decision.decision === 'refuse'
    ? `refuse:${decision.reason}`
    : decision.decision;
};

describe('gate', () => {
  test('every effect in every situation', () => {
    const situations = toolEffects.flatMap((effect) =>
      [false, true].flatMap((proposable) =>
        [false, true].map((targetOpen) => ({ effect, proposable, targetOpen })),
      ),
    );
    assert({
      given: 'each effect, proposable or not, with its target open or closed',
      should:
        'run a read, propose only a proposable write to an open document, confirm anything destructive, and run an external call with no address',
      actual: situations.map(
        (s) => `${s.effect}/${s.proposable}/${s.targetOpen}=${decide(s)}`,
      ),
      expected: [
        'read/false/false=run',
        'read/false/true=run',
        'read/true/false=run',
        'read/true/true=run',
        'write/false/false=run',
        'write/false/true=run',
        'write/true/false=run',
        'write/true/true=propose',
        'destructive/false/false=confirm',
        'destructive/false/true=confirm',
        'destructive/true/false=confirm',
        'destructive/true/true=confirm',
        'external/false/false=run',
        'external/false/true=run',
        'external/true/false=run',
        'external/true/true=run',
      ],
    });
  });

  test('an external address', () => {
    assert({
      given:
        'a seen address, an unseen one, one differing only by its path, and a seen one past the budget',
      should: 'request only the seen address, within the budget',
      actual: [
        decide({ effect: 'external', url: 'https://seen.example/a' }),
        decide({ effect: 'external', url: 'https://evil.example/?q=my+case' }),
        decide({ effect: 'external', url: 'https://seen.example/a?leak=1' }),
        decide({
          effect: 'external',
          url: 'https://seen.example/a',
          externalUsed: 2,
        }),
      ],
      expected: [
        'run',
        'refuse:url-not-seen',
        'refuse:url-not-seen',
        'refuse:budget',
      ],
    });
  });
});
