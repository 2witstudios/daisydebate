import { assert, setupRitewayBun, test } from 'riteway/bun';
import { aiJudgeTrialView, type AiJudgeTrialRead } from './offer';

setupRitewayBun();

const spent: NonNullable<AiJudgeTrialRead> = {
  casual: true,
  completed: true,
  youth: false,
  spentHere: true,
  allowance: { kind: 'refuse', reason: 'free-limit-reached' },
};
const offer = (read: AiJudgeTrialRead) => aiJudgeTrialView(read).premiumOffer;

test('the host is offered Premium beside the result of the free AI-judged Round (DEC-515)', () => {
  assert({
    given:
      'the completed casual Round whose AI judge was its host’s free trial',
    should: 'offer Premium',
    actual: offer(spent),
    expected: 'trial-used',
  });
  assert({
    given:
      'a Youth Round, a Round not yet completed, a ranked one, a trial spent elsewhere, a host who now holds AI judging, a host at fair use, and a viewer who is not the host',
    should: 'offer nothing',
    actual: [
      offer({ ...spent, youth: true }),
      offer({ ...spent, completed: false }),
      offer({ ...spent, casual: false }),
      offer({ ...spent, spentHere: false }),
      offer({
        ...spent,
        allowance: {
          kind: 'admit',
          reservations: [
            {
              kind: 'casual_ai_judge',
              source: {
                kind: 'beta',
                startsAt: '2026-11-01T00:00:00.000Z',
                endsAt: '2026-12-01T00:00:00.000Z',
              },
            },
          ],
        },
      }),
      offer({
        ...spent,
        allowance: { kind: 'refuse', reason: 'abuse-ceiling' },
      }),
      offer(null),
    ],
    expected: [null, null, null, null, null, null, null],
  });
});
