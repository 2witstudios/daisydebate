import { assert, setupRitewayBun, test } from 'riteway/bun';
import { decideBotClaimActivity, decideBotGeneration } from './bot-admission';
setupRitewayBun();
test('speech budget and one-answer recovery preserve terminal admission decisions', () => {
  assert({
    given: 'the exact remaining budget and one extra character',
    should: 'admit the edge and refuse exhausted speech',
    actual: [880, 881].map((spoken) =>
      decideBotGeneration({
        kind: 'tts',
        model: 'voice-1',
        spoken,
        characters: 120,
        budget: 1000,
      }),
    ),
    expected: [
      { kind: 'admit', model: 'voice-1' },
      { kind: 'final', message: 'Speech budget exhausted' },
    ],
  });
  assert({
    given: 'received, spoken and unanswered language requests',
    should: 'never repurchase a speech already received or begun',
    actual: [
      [true, false],
      [false, true],
      [false, false],
    ].map(([answered, said]) =>
      decideBotGeneration({
        kind: 'language',
        workerKind: 'speech',
        model: 'model',
        line: 'turn',
        answered: answered ?? false,
        said: said ?? false,
        continued: false,
      }),
    ),
    expected: [
      { kind: 'final', message: 'Speech already answered' },
      { kind: 'final', message: 'Speech already begun' },
      { kind: 'admit', model: 'model' },
    ],
  });
});

test('a restarted speech buys one continuation per claim, and a point’s line is never the speech’s answer (BOTI-5)', () => {
  const language = (
    line: 'turn' | 'continuation' | 'point',
    facts: { answered?: boolean; said?: boolean; continued?: boolean },
    workerKind = 'speech',
  ) =>
    decideBotGeneration({
      kind: 'language',
      workerKind,
      model: 'model',
      line,
      answered: facts.answered ?? false,
      said: facts.said ?? false,
      continued: facts.continued ?? false,
    });
  assert({
    given:
      'a speech whose seat has said lines: a continuation by a claim that bought none, a second by the same claim, and one with nothing said',
    should:
      'admit the first, refuse the second as final, and refuse a continuation of nothing',
    actual: [
      language('continuation', { answered: true, said: true }),
      language('continuation', { answered: true, said: true, continued: true }),
      language('continuation', {}),
    ],
    expected: [
      { kind: 'admit', model: 'model' },
      { kind: 'final', message: 'Speech already continued' },
      { kind: 'final', message: 'Nothing to continue' },
    ],
  });
  assert({
    given:
      'a fresh opening after lines were said, a point’s line in a speech already answered, and a cross-examination turn',
    should:
      'refuse the opening as today, and admit the point’s line and the cross-examination turn',
    actual: [
      language('turn', { said: true }),
      language('point', { answered: true, said: true }),
      language('turn', { answered: true, said: true }, 'cross_ex'),
    ],
    expected: [
      { kind: 'final', message: 'Speech already begun' },
      { kind: 'admit', model: 'model' },
      { kind: 'admit', model: 'model' },
    ],
  });
});

test('team cross-examination bots answer only across sides, once per side (INTX-11)', () => {
  const side = (s: 'affirmative' | 'negative', slot: number) => ({
    kind: 'side' as const,
    side: s,
    slot,
  });
  const participants = [
    { id: 'aff1', seat: side('affirmative', 0) },
    { id: 'aff2', seat: side('affirmative', 1) },
    { id: 'neg1', seat: side('negative', 0) },
    { id: 'neg2', seat: side('negative', 1) },
    { id: 'judge', seat: { kind: 'judge' as const, slot: 0 } },
  ];
  const round = {
    rules: {
      segments: [
        {
          key: 'CX',
          label: 'Cross-examination',
          type: 'cross_ex' as const,
          speak: { rights: 'all' as const, lead: side('affirmative', 1) },
          durationMs: 180_000,
        },
      ],
    },
    participants,
  };
  const peers = (id: string) => {
    const decided = decideBotClaimActivity(
      round,
      participants.find((row) => row.id === id)!,
      { type: 'cross_ex', rulesSegmentKey: 'CX' },
    );
    return decided.kind === 'ready'
      ? [decided.activity.opensExchange, decided.activity.peerParticipantIds]
      : decided.kind;
  };
  assert({
    given: 'the asker, its partner, and both seats of the answering side',
    should:
      'let the asker answer the other side, the first answerer answer the asking side, and the rest stay quiet',
    actual: ['aff2', 'aff1', 'neg1', 'neg2'].map(peers),
    expected: [
      [true, ['neg1', 'neg2']],
      [false, []],
      [false, ['aff1', 'aff2']],
      [false, []],
    ],
  });
  const afterLeave = {
    ...round,
    checkpoint: { absent_participant_ids: ['neg1'] },
  };
  const peersAfter = (id: string) => {
    const decided = decideBotClaimActivity(
      afterLeave,
      participants.find((row) => row.id === id)!,
      { type: 'cross_ex', rulesSegmentKey: 'CX' },
    );
    return decided.kind === 'ready' ? decided.activity.peerParticipantIds : [];
  };
  assert({
    given: 'the answering side’s first seat gone from the Round',
    should:
      'let its partner answer the asking side, and the asker answer only the seat still there',
    actual: [peersAfter('neg2'), peersAfter('aff2')],
    expected: [['aff1', 'aff2'], ['neg2']],
  });
});
