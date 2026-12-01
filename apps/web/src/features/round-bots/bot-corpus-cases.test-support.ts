import type {
  Answer,
  CorpusScript,
  Fault,
  PublisherStep,
  Reply,
  SpeakerStep,
} from './bot-corpus.test-support';

/**
 * The corpus's scripted rounds. The named ones restate the scenarios of the
 * publisher's and speaker's unit tests as they stood at `bfb17fa8d`; the
 * generated ones are drawn from a fixed seed list, so the corpus never
 * changes unless the bot does.
 */
const say = (...texts: readonly string[]) =>
  texts.map((text, index) => ({ text, ms: [120, 260, 80, 400][index % 4]! }));
const fail = (fault: Fault, delayMs = 0): Reply => ({ fail: fault, delayMs });
const slow = (delayMs: number): Reply => ({ delayMs });
const ok: Reply = {};
const wake: SpeakerStep = { wake: true };
const advance = (ms: number) => ({ advance: ms });
const ended: SpeakerStep = { peer: 'end-of-turn' };
const spoke: SpeakerStep = { peer: 'speech-start' };
const bargeIn: SpeakerStep = { peer: 'barge-in' };
/** The peer's speech has gone on past an interjection's length. */
const spokeOn: SpeakerStep = { peer: 'sustained' };
/** A sound that ends under a turn's worth of speech: an interjection, a one-word reply, a cough. */
const brief = (spokeForMs: number, wordless = false): SpeakerStep => ({
  peer: 'end-of-turn',
  spokeForMs,
  ...(wordless ? { wordless: true as const } : {}),
});
const two = say('One.', 'Two.');
const four = say('One.', 'Two.', 'Three.', 'Four.');

const publisher = (
  name: string,
  steps: readonly PublisherStep[],
  store: Extract<CorpusScript, { kind: 'publisher' }>['store'] = {},
): CorpusScript => ({ kind: 'publisher', name, steps, store });
const opened = [{ start: true }, advance(10), { deadline: true }] as const;
const p = (id: string, ms: number, extra: object = {}) =>
  ({ publish: id, ms, ...extra }) as PublisherStep;

const publisherCases: readonly CorpusScript[] = [
  publisher('two phrases stream on one track and close whole', [
    ...opened,
    p('a', 50),
    p('b', 50),
    advance(450),
    { query: true },
  ]),
  publisher(
    'a floor read stalling beside the audio',
    [...opened, p('a', 1000)],
    { floor: [slow(200), slow(200)] },
  ),
  publisher(
    'a start refused because the room changed rejoins',
    [...opened, p('a', 100), p('b', 100)],
    { begin: [fail('room-changed')] },
  ),
  publisher(
    'a floor lost mid-phrase cuts the line',
    [...opened, p('a', 1000), { query: true }],
    { floor: [ok, fail('conflict')] },
  ),
  publisher('a barge-in cuts the line at the words played', [
    ...opened,
    p('a', 1000, { abortAfterMs: 400 }),
    { query: true },
  ]),
  publisher('a phrase that cannot finish before the stop never starts', [
    ...opened,
    p('a', 1000, { stopAtMs: 600 }),
    p('b', 100, { stopAtMs: 600 }),
  ]),
  publisher('a phrase that just fits plays whole', [
    ...opened,
    p('a', 500, { stopAtMs: 520 }),
  ]),
  publisher(
    'a deadline read on a slow verify',
    [{ start: true }, advance(10), { deadline: true }],
    { verify: [ok, slow(80)], dueMs: 5000 },
  ),
  publisher(
    'a close stalling never delays the next phrase',
    [...opened, p('a', 100), p('b', 100), p('c', 100), advance(500)],
    { end: [slow(200), slow(200)] },
  ),
  publisher('a tail cleared after its handoff closes cut', [
    ...opened,
    p('a', 500),
    { silence: true },
    advance(500),
    { query: true },
  ]),
  publisher(
    'a start that fails once is asked again',
    [...opened, p('a', 100), advance(400)],
    { begin: [fail('lost')] },
  ),
  publisher(
    'a refused start plays nothing',
    [...opened, p('a', 100), p('b', 100)],
    { begin: [fail('conflict')] },
  ),
  publisher(
    'a phrase asked ahead during the first join',
    [
      { start: true },
      { writeAhead: 'b', ms: 100 },
      p('a', 100),
      p('b', 100),
      advance(400),
    ],
    { join: [slow(50)] },
  ),
  publisher(
    'a slow start is authorized ahead',
    [
      ...opened,
      p('a', 600),
      { writeAhead: 'b', ms: 200 },
      p('b', 200),
      advance(500),
    ],
    { begin: [ok, slow(300)] },
  ),
  publisher('a phrase authorized ahead but never said', [
    ...opened,
    p('a', 300),
    { writeAhead: 'b', ms: 100 },
    { discard: true },
    advance(500),
    { query: true },
  ]),
  publisher(
    'an end whose answer is lost',
    [
      ...opened,
      p('a', 100),
      advance(500),
      { query: true },
      p('b', 100),
      advance(500),
    ],
    { end: [fail('lost'), fail('lost'), fail('lost')] },
  ),
  publisher(
    'an end that keeps failing is asked again at the next phrase',
    [
      ...opened,
      p('a', 100),
      advance(500),
      p('b', 100),
      advance(500),
      p('c', 100),
      advance(500),
    ],
    { end: [fail('lost'), fail('lost'), fail('lost'), ok, ok] },
  ),
  publisher(
    'an end refused for good is not asked again',
    [...opened, p('a', 100), advance(500), p('b', 100), advance(500)],
    { end: [fail('conflict')] },
  ),
  publisher('the first clear inside a tail cuts it', [
    ...opened,
    p('a', 300),
    { silence: true },
    advance(50),
    { silence: true },
    advance(500),
  ]),
  publisher('a hard stop cut is measured from what was handed', [
    ...opened,
    p('a', 1000, { stopAtMs: 500 }),
    advance(500),
  ]),
  publisher(
    'a floor read failing for a passing reason does not cut',
    [...opened, p('a', 800)],
    { floor: [fail('lost'), fail('lost')] },
  ),
  publisher(
    'after a refused start nothing after it is authorized ahead',
    [
      ...opened,
      p('a', 300),
      { writeAhead: 'b', ms: 100 },
      p('b', 100),
      { writeAhead: 'c', ms: 100 },
      p('c', 100),
    ],
    { begin: [ok, fail('conflict')] },
  ),
  publisher(
    'a stop before a phrase’s audio silences the tail before it',
    [...opened, p('a', 400), p('b', 200, { abortAfterMs: 0 }), advance(500)],
    { begin: [ok, slow(50)] },
  ),
  publisher(
    'the claim ends while a start backs off',
    [
      ...opened,
      p('a', 100, { detach: true }),
      advance(20),
      { close: true },
      advance(400),
    ],
    { begin: [fail('lost'), fail('lost')] },
  ),
  publisher(
    'a cut line whose end keeps failing is asked again at its credit',
    [
      ...opened,
      p('a', 1000, { abortAfterMs: 400 }),
      advance(500),
      p('b', 100),
      advance(500),
    ],
    { end: [fail('lost'), fail('lost'), fail('lost')] },
  ),
  publisher(
    'a start backing off writes nothing once the claim ends',
    [...opened, p('a', 100, { abortAfterMs: 50 }), { close: true }],
    { begin: [fail('lost'), fail('lost')] },
  ),
  publisher(
    'a reveal refused as the audio starts stops the phrase',
    [...opened, p('a', 500), { query: true }],
    { reveal: [fail('conflict')] },
  ),
  publisher('a phrase shorter than the lead', [
    ...opened,
    p('a', 100),
    p('b', 100),
    advance(500),
  ]),
  publisher(
    'a handoff failing before its audio starts writes no line',
    [...opened, p('a', 200), advance(500)],
    { failFrames: [3] },
  ),
  publisher(
    'a handoff failing mid-phrase',
    [...opened, p('a', 800), advance(500)],
    { failFrames: [50] },
  ),
  publisher(
    'a reveal retrying lands before the next',
    [...opened, p('a', 100), p('b', 100), advance(500)],
    { reveal: [fail('lost', 30), slow(10)] },
  ),
  publisher('a short phrase barged in on before its audio', [
    ...opened,
    p('a', 400),
    p('b', 50, { abortAfterMs: 100 }),
    advance(500),
  ]),
  publisher(
    'a short phrase whose reveal fails after its handoff',
    [...opened, p('a', 50), advance(500)],
    { reveal: [fail('conflict', 400)] },
  ),
  publisher(
    'a stop while the next phrase is authorized',
    [...opened, p('a', 300), p('b', 100, { abortAfterMs: 20 }), advance(500)],
    { begin: [ok, slow(100)] },
  ),
  publisher(
    'an authorization asked ahead that failed is asked again',
    [
      ...opened,
      p('a', 400),
      { writeAhead: 'b', ms: 100 },
      p('b', 100),
      advance(500),
    ],
    { begin: [ok, fail('lost'), fail('lost'), fail('lost')] },
  ),
  publisher(
    'a stop while a short phrase waits on a slow reveal',
    [...opened, p('a', 50, { abortAfterMs: 380 }), advance(500)],
    { reveal: [slow(500)] },
  ),
  publisher(
    'the claim’s end waits for an end retry in flight',
    [...opened, p('a', 100), advance(400), p('b', 100), { close: true }],
    { end: [fail('lost'), fail('lost'), fail('lost'), slow(100)] },
  ),
  publisher('a clear at the exact handoff instant', [
    ...opened,
    p('a', 30),
    { silence: true },
    advance(500),
  ]),
  publisher('the next phrase’s stop cuts the tail before', [
    ...opened,
    p('a', 400),
    p('b', 400, { abortAfterMs: 30 }),
    advance(500),
    { query: true },
  ]),
  publisher('a publish after close is refused', [
    ...opened,
    p('a', 100),
    { close: true },
    p('b', 100),
  ]),
  publisher('a publish already aborted', [
    ...opened,
    p('a', 100, { abortAfterMs: 0 }),
  ]),
  publisher(
    'a join that fails is joined again',
    [
      { start: true },
      advance(10),
      { deadline: true },
      p('a', 100),
      advance(500),
    ],
    { join: [fail('lost')] },
  ),
  publisher('a phrase not in whole frames is padded', [
    ...opened,
    p('a', 105),
    advance(500),
  ]),
  publisher('a publish asked already stopped', [
    ...opened,
    p('a', 100, { preAborted: true }),
  ]),
  publisher(
    'a stop while the track is still joining',
    [
      { start: true },
      p('a', 100, { abortAfterMs: 50, stopAtMs: 60_000 }),
      advance(500),
    ],
    { join: [slow(100)] },
  ),
  publisher(
    'a claim closed while its track is joining',
    [{ start: true }, advance(50), { close: true }],
    { join: [slow(200)] },
  ),
  publisher(
    'an early join that fails at its first use is joined again',
    [{ start: true }, p('a', 100, { stopAtMs: 60_000 }), advance(500)],
    { join: [fail('lost', 100)] },
  ),
  publisher(
    'a native close that fails fails the claim close',
    [...opened, p('a', 100), advance(500), { close: true }],
    { leave: [fail('lost')] },
  ),
  publisher(
    'the claim closing while a replacement track joins waits for it',
    [
      { start: true },
      advance(10),
      p('a', 100, { stopAtMs: 60_000, detach: true }),
      advance(90),
      { close: true },
    ],
    { unusable: [0], leave: [slow(50)], join: [ok, slow(200)] },
  ),
  publisher(
    'a broken track is closed once, and the claim waits for its close',
    [
      { start: true },
      advance(10),
      p('a', 100, { stopAtMs: 60_000, detach: true }),
      advance(20),
      { close: true },
    ],
    { unusable: [0], leave: [slow(300)], join: [ok, slow(200)] },
  ),
  // The old closure wrote this phrase into the closed track (ISSUE-1529).
  publisher(
    'a start granted after the claim closed plays nothing',
    [...opened, p('a', 100, { detach: true }), { close: true }, advance(500)],
    { begin: [slow(200)] },
  ),
];

const speaker = (
  name: string,
  segment: 'speech' | 'cross_ex',
  steps: readonly SpeakerStep[],
  rest: Partial<Extract<CorpusScript, { kind: 'speaker' }>> = {},
): CorpusScript => ({ kind: 'speaker', name, segment, steps, ...rest });
const speakerCases: readonly CorpusScript[] = [
  speaker(
    'a speech delivers its phrases once',
    'speech',
    [wake, advance(2000), wake, advance(2000)],
    { answers: [{ phrases: four }] },
  ),
  speaker(
    'refused authority waits without spending attempts',
    'speech',
    [wake, advance(500), wake, advance(3000), wake, advance(3000)],
    {
      answers: [{ phrases: two }],
      store: { begin: [fail('conflict'), fail('conflict')] },
    },
  ),
  speaker(
    'provider failures stop after the bounded attempts',
    'speech',
    [wake, advance(3000), wake, advance(3000), wake, advance(3000)],
    { answers: [{ phrases: two, fail: 'lost' }] },
  ),
  speaker(
    'a respondent stays silent until a question ends',
    'cross_ex',
    [wake, advance(500), spoke, advance(300), ended, wake, advance(3000)],
    { opensExchange: false, answers: [{ phrases: two }] },
  ),
  speaker(
    'cross-ex answers each turn once and a talk-over turn replaces the answer',
    'cross_ex',
    [
      wake,
      advance(100),
      bargeIn,
      advance(1000),
      ended,
      wake,
      advance(3000),
      ended,
      wake,
      advance(3000),
    ],
    { answers: [{ phrases: four }] },
  ),
  speaker(
    'a peer speaking over a queued tail silences it',
    'cross_ex',
    [wake, advance(390), spoke, advance(1000), ended, wake, advance(3000)],
    { answers: [{ phrases: say('One.') }] },
  ),
  speaker(
    'the speech ending stops voicing ahead',
    'speech',
    [wake, advance(700)],
    {
      answers: [
        { phrases: say('One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.') },
      ],
      store: { dueMs: 800 },
    },
  ),
  speaker(
    'a paid answer is kept through settlement failures',
    'speech',
    [wake, advance(500), wake, advance(3000), wake, advance(3000)],
    { answers: [{ phrases: two, settle: [fail('lost'), fail('capacity')] }] },
  ),
  speaker(
    'a final refusal ends the speech',
    'speech',
    [wake, advance(500), wake, advance(3000)],
    { answers: [{ phrases: two }], store: { begin: [fail('final')] } },
  ),
  speaker(
    'a kept cross-ex answer is dropped on a new peer turn',
    'cross_ex',
    [wake, advance(10), ended, wake, advance(400), ended, wake, advance(3000)],
    {
      answers: [{ phrases: two }],
      store: { begin: [fail('lost'), fail('lost'), fail('lost')] },
    },
  ),
  speaker(
    'an empty answer is dropped',
    'speech',
    [wake, advance(300), wake, advance(3000), wake, advance(3000)],
    { answers: [{ phrases: [] }, { phrases: two }] },
  ),
  speaker(
    'hearing loss and a peer during preparation cancel nothing',
    'cross_ex',
    [wake, spoke, advance(10), ended, wake, advance(3000)],
    { answers: [{ phrases: two, delayMs: 200 }] },
  ),
  speaker(
    'never start over a peer mid-turn',
    'cross_ex',
    [ended, wake, advance(5), spoke, advance(500), ended, wake, advance(3000)],
    { opensExchange: false, answers: [{ phrases: two }] },
  ),
  speaker(
    // The hard stop is read before the floor (Codex on #944): a peer who
    // begins while the read is pending holds every phrase until they stop.
    'a peer who starts during the deadline read is waited out',
    'cross_ex',
    [
      ended,
      wake,
      advance(100),
      spoke,
      advance(500),
      { peer: 'end-of-turn', spokeForMs: 300 },
      advance(3000),
    ],
    {
      opensExchange: false,
      answers: [{ phrases: two }],
      store: { verify: [{ delayMs: 300 }] },
    },
  ),
  speaker(
    'errors in one turn never mute a later one',
    'cross_ex',
    [wake, advance(3000), wake, advance(3000), ended, wake, advance(3000)],
    {
      answers: [
        { phrases: two, fail: 'lost' },
        { phrases: two, fail: 'lost' },
        { phrases: two },
      ],
    },
  ),
  speaker(
    'the asking seat presses an unanswered question then moves on',
    'cross_ex',
    [wake, advance(2000), advance(9000), advance(9000), wake, advance(3000)],
    {
      answers: [
        { phrases: say('Question?') },
        { phrases: say('Again?', 'Really.') },
      ],
    },
  ),
  speaker(
    'a respondent is never pressed',
    'cross_ex',
    [wake, advance(20_000)],
    { opensExchange: false, answers: [{ phrases: two }] },
  ),
  speaker(
    'a full provider budget keeps a cross-ex answer',
    'cross_ex',
    [wake, advance(500), wake, advance(3000), wake, advance(3000)],
    { answers: [{ phrases: two }], voices: { 'One.': [fail('busy')] } },
  ),
  speaker(
    'no later phrase starts over a peer who began in the gap',
    'cross_ex',
    [wake, advance(115), spoke, advance(500), ended, wake, advance(3000)],
    { answers: [{ phrases: four }] },
  ),
  speaker(
    'a claim that stops abandons the answer',
    'cross_ex',
    [wake, advance(50), { stop: true }],
    { answers: [{ phrases: four, gapMs: 400 }] },
  ),
  speaker(
    'a peer going on before the answer is bought costs nothing',
    'cross_ex',
    [
      ended,
      wake,
      spoke,
      ended,
      wake,
      spoke,
      advance(3000),
      ended,
      wake,
      advance(3000),
    ],
    { opensExchange: false, answers: [{ phrases: two, delayMs: 50 }] },
  ),
  speaker(
    'capacity refusals defer without spending attempts',
    'speech',
    [
      wake,
      advance(10),
      wake,
      advance(3000),
      wake,
      advance(3000),
      wake,
      advance(3000),
    ],
    {
      answers: [
        { phrases: two, fail: 'capacity' },
        { phrases: two, fail: 'capacity' },
        { phrases: two },
      ],
    },
  ),
  speaker(
    'a deferred turn resumes at its refused step',
    'speech',
    [
      wake,
      advance(500),
      wake,
      advance(3000),
      wake,
      advance(3000),
      wake,
      advance(3000),
    ],
    {
      answers: [{ phrases: four, settle: [fail('capacity')] }],
      voiceSettles: { 'Two.': [fail('capacity')] },
      voices: { 'Three.': [fail('capacity')] },
    },
  ),
  speaker(
    'a phrase whose start outcome is unknown keeps its line id',
    'speech',
    [wake, advance(500), wake, advance(3000)],
    {
      answers: [{ phrases: two }],
      store: { begin: [fail('lost'), fail('lost'), fail('lost')] },
    },
  ),
  speaker(
    'a phrase cut and closed is said again as a new line',
    'speech',
    [wake, advance(500), wake, advance(3000)],
    {
      answers: [{ phrases: say('One long.', 'Two.') }],
      store: { floor: [fail('conflict')] },
    },
  ),
  speaker(
    'a voice still settling is awaited once',
    'speech',
    [wake, advance(3000)],
    { answers: [{ phrases: four }], voiceSettles: { 'Two.': [slow(500)] } },
  ),
  speaker(
    'an incident stops the job and the same answer resumes',
    'speech',
    [wake, advance(150), wake, advance(3000), wake, advance(3000)],
    { answers: [{ phrases: four }], store: { begin: [ok, fail('incident')] } },
  ),
  speaker(
    'an incident cutting the tail before resumes there',
    'speech',
    [wake, advance(500), wake, advance(3000)],
    { answers: [{ phrases: four }], store: { reveal: [ok, fail('incident')] } },
  ),
  speaker(
    'a failed native handoff is a recorded failure',
    'speech',
    [wake, advance(500), wake, advance(3000)],
    { answers: [{ phrases: two }], store: { failFrames: [5] } },
  ),
  speaker(
    'the segment end stops at the last whole phrase',
    'speech',
    [wake, advance(2000)],
    { answers: [{ phrases: four }], store: { dueMs: 500 } },
  ),
  speaker(
    'a voice ahead failing is voiced again in turn',
    'speech',
    [wake, advance(3000)],
    {
      answers: [{ phrases: four }],
      voices: { 'Two.': [fail('lost')], 'Three.': [fail('capacity')] },
    },
  ),
  speaker(
    'a prefetched answer whose settlement failed',
    'speech',
    [wake, advance(3000), wake, advance(3000)],
    { answers: [{ phrases: four }], voiceSettles: { 'Two.': [fail('lost')] } },
  ),
  speaker(
    'a final phrase whose start fails for good',
    'speech',
    [wake, advance(500), wake, advance(3000)],
    { answers: [{ phrases: two }], store: { begin: [ok, fail('conflict')] } },
  ),
  speaker(
    'short openings wait for the next voices',
    'speech',
    [wake, advance(3000)],
    {
      answers: [{ phrases: say('A.', 'B.', 'C.', 'D.') }],
      voices: { 'B.': [slow(200)], 'C.': [slow(400)] },
    },
  ),
  speaker(
    'a streamed answer starts with its first phrase',
    'speech',
    [wake, advance(5000), wake, advance(1000)],
    { answers: [{ phrases: four, gapMs: 300 }] },
  ),
  speaker(
    'an answer cut short is spoken to its last phrase',
    'speech',
    [wake, advance(3000), wake, advance(3000)],
    { answers: [{ phrases: two, gapMs: 100, cut: true }] },
  ),
  speaker(
    'after a refusal the speaker wakes itself',
    'speech',
    [wake, advance(5000)],
    { answers: [{ phrases: two }], voices: { 'One.': [fail('capacity')] } },
  ),
  speaker(
    'an unanswered question pressed voices its later phrases ahead',
    'cross_ex',
    [wake, advance(1000), advance(9000), advance(3000)],
    { answers: [{ phrases: say('Q?') }, { phrases: four }] },
  ),
  speaker(
    'a replayed end of turn is not answered again',
    'cross_ex',
    [
      ended,
      wake,
      advance(3000),
      { ...ended, replay: true },
      wake,
      advance(3000),
      ended,
      wake,
      advance(3000),
    ],
    { opensExchange: false, answers: [{ phrases: two }] },
  ),
  speaker(
    'a pause from one turn never holds the next',
    'cross_ex',
    [wake, advance(100), ended, wake, advance(3000)],
    { answers: [{ phrases: two, fail: 'capacity' }, { phrases: two }] },
  ),
  speaker(
    'a cross-examination turn starts with its first phrase and holds nothing',
    'cross_ex',
    [wake, advance(3000)],
    {
      answers: [{ phrases: four }],
      voices: { 'Two.': [slow(400)], 'Three.': [slow(400)] },
    },
  ),
  speaker(
    'an interjection hushes the phrase in play and the answer goes on',
    'cross_ex',
    [
      wake,
      advance(200),
      bargeIn,
      advance(300),
      brief(300, true),
      advance(3000),
    ],
    { answers: [{ phrases: four }] },
  ),
  speaker(
    'an interjection with words is that peer’s turn and the witness says no more',
    'cross_ex',
    [
      ended,
      advance(300),
      bargeIn,
      advance(300),
      brief(450),
      advance(3000),
      ended,
      advance(3000),
    ],
    {
      opensExchange: false,
      answers: [
        { phrases: four },
        { phrases: [], pass: true },
        { phrases: two },
      ],
    },
  ),
  speaker(
    'a one-word reply over the asking seat’s question is followed up, not asked again',
    'cross_ex',
    [wake, advance(600), bargeIn, advance(250), brief(350), advance(4000)],
    {
      answers: [
        { phrases: [{ text: 'A long first question?', ms: 1500 }] },
        { phrases: say('And why?') },
      ],
    },
  ),
  speaker(
    'an answer that ends while an interjection is unheard owes it as a brief turn',
    'cross_ex',
    [ended, advance(900), bargeIn, advance(250), brief(300), advance(4000)],
    {
      opensExchange: false,
      answers: [
        { phrases: [{ text: 'One whole answer.', ms: 1000 }] },
        { phrases: two },
      ],
    },
  ),
  speaker(
    'a peer who starts while the deadline is read is not talked over',
    'cross_ex',
    [ended, advance(10), spoke, advance(900), ended, advance(3000)],
    {
      opensExchange: false,
      answers: [
        { phrases: [{ text: 'One long sentence said.', ms: 1500 }] },
        { phrases: two },
      ],
      store: { verify: [slow(30), slow(30)] },
    },
  ),
  speaker(
    'a short answer talked over in its last moments is said again',
    'cross_ex',
    [ended, advance(150), spoke, advance(250), brief(250, true), advance(3000)],
    {
      opensExchange: false,
      answers: [{ phrases: [{ text: 'No it does not.', ms: 400 }] }],
    },
  ),
  speaker(
    'a hush that lands while a line is still being written counts what played',
    'cross_ex',
    [
      ended,
      advance(350),
      bargeIn,
      advance(250),
      brief(250, true),
      advance(3000),
    ],
    {
      opensExchange: false,
      answers: [
        {
          phrases: [
            { text: 'Mostly heard.', ms: 400 },
            { text: 'Then this.', ms: 300 },
          ],
        },
      ],
      store: { reveal: [slow(400)] },
    },
  ),
  speaker(
    'an interjection before a phrase is heard plays nothing twice',
    'cross_ex',
    [wake, bargeIn, advance(300), brief(300, true), advance(3000)],
    { answers: [{ phrases: two }], store: { begin: [slow(50)] } },
  ),
  speaker(
    'a third interjection in a row is talked through',
    'cross_ex',
    [
      wake,
      advance(300),
      bargeIn,
      advance(200),
      brief(250, true),
      advance(1200),
      bargeIn,
      advance(200),
      brief(250, true),
      advance(1200),
      bargeIn,
      advance(300),
      brief(250, true),
      advance(5000),
    ],
    { answers: [{ phrases: [{ text: 'One long sentence said.', ms: 2000 }] }] },
  ),
  speaker(
    'a peer who keeps talking takes the floor even after two interjections',
    'cross_ex',
    [
      wake,
      advance(300),
      bargeIn,
      advance(200),
      brief(250, true),
      advance(1200),
      bargeIn,
      advance(200),
      brief(250, true),
      advance(1200),
      bargeIn,
      advance(500),
      spokeOn,
      advance(800),
      ended,
      advance(4000),
    ],
    {
      answers: [
        { phrases: [{ text: 'One long sentence said.', ms: 2000 }] },
        { phrases: two },
      ],
    },
  ),
  speaker(
    'a phrase mostly heard when hushed is not said again',
    'cross_ex',
    [
      wake,
      advance(850),
      bargeIn,
      advance(200),
      brief(250, true),
      advance(3000),
    ],
    {
      answers: [
        {
          phrases: [
            { text: 'First one.', ms: 1000 },
            { text: 'Second one.', ms: 1000 },
          ],
        },
      ],
    },
  ),
  speaker(
    'a tail silenced between phrases is said again once the floor is free',
    'cross_ex',
    [wake, advance(50), spoke, advance(200), brief(300, true), advance(3000)],
    { answers: [{ phrases: two, gapMs: 400 }] },
  ),
  speaker(
    'a one-word reply is answered once its words are heard',
    'cross_ex',
    [wake, advance(1000), spoke, advance(350), brief(350), advance(3000)],
    { answers: [{ phrases: say('Question?') }, { phrases: say('And why?') }] },
  ),
  speaker(
    'a sound with no words is owed nothing and the question is pressed',
    'cross_ex',
    [wake, advance(1000), spoke, advance(350), brief(350, true), advance(9000)],
    { answers: [{ phrases: say('Question?') }, { phrases: say('Well?') }] },
  ),
  speaker(
    'a respondent passes on words that ask nothing and answers the next question',
    'cross_ex',
    [ended, advance(3000), ended, advance(3000)],
    {
      opensExchange: false,
      answers: [{ phrases: [], pass: true }, { phrases: two }],
    },
  ),
  speaker(
    'an asking seat that passes keeps its question open and presses it',
    'cross_ex',
    [wake, advance(1000), ended, advance(9000)],
    {
      answers: [
        { phrases: say('Question?') },
        { phrases: [], pass: true },
        { phrases: say('Well?') },
      ],
    },
  ),
  speaker(
    'a respondent answers a one-word question and ignores a cough',
    'cross_ex',
    [
      spoke,
      advance(300),
      brief(300, true),
      advance(3000),
      spoke,
      advance(300),
      brief(300),
      advance(3000),
    ],
    { opensExchange: false, answers: [{ phrases: two }] },
  ),
];

/** A small seeded generator, so generated cases never change. */
function drawsFrom(seed: number) {
  let state = seed >>> 0;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % limit;
  };
}
const FAULTS: readonly Fault[] = [
  'lost',
  'conflict',
  'room-changed',
  'incident',
];
const repliesOf = (draw: Draw, length: number) =>
  Array.from({ length }, (): Reply => {
    const kind = draw(6);
    if (kind === 0) return fail(FAULTS[draw(FAULTS.length)]!, draw(3) * 40);
    if (kind === 1) return slow(draw(8) * 50);
    return ok;
  });

/** A draw below `limit`, as `@daisy/seeded-random/testing` gives a walk. */
type Draw = (limit: number) => number;

/** A publisher round built from draws: phrases, stops, clears and stub answers. */
export function generatedPublisher(name: string, draw: Draw): CorpusScript {
  const steps: PublisherStep[] = [...opened];
  const count = 2 + draw(5);
  const stop = draw(3) === 0 ? 300 + draw(2000) : undefined;
  for (let index = 0; index < count; index++) {
    const id = `p${index}`;
    const ms = (1 + draw(60)) * 10;
    if (draw(3) === 0) steps.push({ writeAhead: id, ms });
    steps.push(
      p(id, ms, {
        ...(stop === undefined ? {} : { stopAtMs: stop }),
        ...(draw(4) === 0 ? { abortAfterMs: draw(500) } : {}),
      }),
    );
    if (draw(3) === 0) steps.push({ silence: true });
    if (draw(3) === 0) steps.push(advance(draw(400)));
    if (draw(5) === 0) steps.push({ discard: true });
  }
  steps.push({ query: true });
  if (draw(2) === 0) steps.push({ close: true }, p('late', 100));
  return publisher(name, steps, {
    begin: repliesOf(draw, 6),
    reveal: repliesOf(draw, 6),
    end: repliesOf(draw, 6),
    floor: repliesOf(draw, 10),
    ...(draw(4) === 0 ? { failFrames: [draw(200)] } : {}),
  });
}

/** A speaker round built from draws: answers, peers, wakes and stub answers. */
export function generatedSpeaker(
  name: string,
  draw: Draw,
  /** Whether the hearing may report a turn's end twice. */
  replays = false,
): CorpusScript {
  const segment = draw(2) === 0 ? 'speech' : 'cross_ex';
  const texts = ['One.', 'Two.', 'Three.', 'Four.', 'Five.'].slice(
    0,
    1 + draw(5),
  );
  const answers: Answer[] = Array.from({ length: 3 }, () => ({
    phrases: say(...texts),
    ...(draw(4) === 0 ? { fail: FAULTS[draw(2)]! } : {}),
    ...(draw(3) === 0 ? { gapMs: draw(300) } : {}),
    ...(draw(4) === 0 ? { cut: true } : {}),
    settle: repliesOf(draw, 2),
  }));
  const steps: SpeakerStep[] = [];
  const moves: readonly (() => SpeakerStep)[] = [
    () => wake,
    () => advance(draw(1500)),
    () => ended,
    () => spoke,
    () => bargeIn,
  ];
  // A turn's end can be reported again only once it was reported at all.
  const replay = (): SpeakerStep => ({ ...ended, replay: true });
  for (let index = 0; index < 6 + draw(10); index++) {
    const turnEnded = steps.some(
      (step) => 'peer' in step && step.peer === 'end-of-turn',
    );
    const offered = replays && turnEnded ? [...moves, replay] : moves;
    const move = offered[draw(segment === 'speech' ? 2 : offered.length)]!();
    steps.push(move);
    // The seat's pulse follows what its hearing reports, as it does live.
    if ('peer' in move && draw(3) > 0) steps.push(wake);
  }
  steps.push(advance(5000), wake, advance(5000));
  // A speech's claim is its speaker's; only cross-examination draws who asks.
  const asks = draw(2) === 0;
  return speaker(name, segment, steps, {
    opensExchange: segment === 'speech' || asks,
    answers,
    voices: Object.fromEntries(texts.map((text) => [text, repliesOf(draw, 2)])),
    voiceSettles: Object.fromEntries(
      texts.map((text) => [text, repliesOf(draw, 1)]),
    ),
    store: {
      begin: repliesOf(draw, 4),
      reveal: repliesOf(draw, 4),
      end: repliesOf(draw, 3),
      floor: repliesOf(draw, 6),
      ...(draw(3) === 0 ? { dueMs: 500 + draw(4000) } : {}),
    },
  });
}

/**
 * A cross-examination built from draws, with what an exchange between
 * people holds: turns of every length, sounds with no words, talk-overs and
 * replies that pass.
 */
export function generatedExchange(name: string, draw: Draw): CorpusScript {
  const texts = ['One.', 'Two.', 'Three.', 'Four.', 'Five.'].slice(
    0,
    1 + draw(4),
  );
  const phrases = texts.map((text) => ({ text, ms: (10 + draw(140)) * 10 }));
  const answers: Answer[] = Array.from({ length: 4 }, () =>
    draw(5) === 0
      ? { phrases: [], pass: true as const }
      : {
          phrases,
          ...(draw(4) === 0 ? { delayMs: draw(600) } : {}),
          ...(draw(3) === 0 ? { gapMs: draw(400) } : {}),
        },
  );
  const steps: SpeakerStep[] = [];
  const moves: readonly (() => SpeakerStep)[] = [
    () => wake,
    () => advance(draw(2500)),
    () => ended,
    () => brief(150 + draw(650), draw(2) === 0),
    () => spoke,
    () => bargeIn,
    () => spokeOn,
  ];
  // The hearing reports speech going on only for a peer already mid-turn.
  let midTurn = false;
  for (let index = 0; index < 8 + draw(12); index++) {
    const drawn = moves[draw(moves.length)]!();
    const step: SpeakerStep = drawn === spokeOn && !midTurn ? spoke : drawn;
    if ('peer' in step) midTurn = step.peer !== 'end-of-turn';
    steps.push(step);
  }
  // Whoever was mid-turn finishes, and what that owes is left to play out.
  steps.push(ended, advance(6000));
  return speaker(name, 'cross_ex', steps, {
    opensExchange: draw(2) === 0,
    answers,
  });
}

/** The corpus seeds: fixed, so the corpus is the same on every run. */
const SEEDS = Array.from({ length: 40 }, (_, index) => index + 1);
const EXCHANGE_SEEDS = Array.from({ length: 20 }, (_, index) => index + 1);

/**
 * Points of information (BOTI-7), on the harness's 60 s speech taking
 * offers from 10 s to 50 s (a 5 s point, a 5 s lapse). Its six-second
 * sentences end at 6, 12, 18 and 24 s; the opponent's seeded instants for
 * this Round, segment and seat fall at 22,976 and 35,110 ms.
 */
const long = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    text: `Sentence ${index + 1}.`,
    ms: 6000,
  }));
const offerAt = (atMs: number): SpeakerStep => ({
  floor: {
    interjection: { phase: 'requested', requests: [{ who: 'peer', atMs }] },
  },
});
const heldBy = (who: string, atMs: number): SpeakerStep => ({
  floor: { interjection: { phase: 'speaking', who, atMs } },
});
const pointEnded = (
  who: string,
  fromMs: number,
  toMs: number,
): SpeakerStep => ({
  floor: {
    interjection: { phase: 'none' },
    points: [{ who, fromMs, toMs }],
  },
});
const pointCases: readonly CorpusScript[] = [
  speaker(
    'a bot speaker accepts a point at its sentence boundary',
    'speech',
    [
      wake,
      advance(11_000),
      offerAt(11_000),
      advance(800),
      heldBy('peer', 11_700),
      advance(1_200),
    ],
    { answers: [{ phrases: long(4) }], points: { role: 'owner' } },
  ),
  speaker(
    'a bot speaker over its quota declines every offer',
    'speech',
    [
      wake,
      advance(21_000),
      offerAt(21_000),
      advance(2_800),
      { floor: { interjection: { phase: 'none' } } },
      advance(1_200),
    ],
    {
      answers: [{ phrases: long(5) }],
      points: {
        role: 'owner',
        floor: { points: [{ who: 'other', fromMs: 10_500, toMs: 15_500 }] },
      },
    },
  ),
  speaker(
    'a bot speaker answers a second before an offer lapses',
    'speech',
    [
      wake,
      advance(12_500),
      offerAt(12_500),
      advance(4_200),
      heldBy('peer', 16_600),
      advance(1_300),
    ],
    { answers: [{ phrases: long(4) }], points: { role: 'owner' } },
  ),
  speaker(
    'a bot speaker holds for a point, replies and resumes',
    'speech',
    [
      wake,
      advance(11_000),
      offerAt(11_000),
      advance(1_300),
      heldBy('peer', 12_100),
      advance(5_000),
      pointEnded('peer', 12_100, 17_100),
      advance(14_000),
    ],
    {
      answers: [{ phrases: long(4) }],
      points: { role: 'owner', lines: [slow(400)] },
    },
  ),
  speaker(
    'a bot speaker says thank you when its reply is late',
    'speech',
    [
      wake,
      advance(11_000),
      offerAt(11_000),
      advance(1_300),
      heldBy('peer', 12_100),
      advance(5_000),
      pointEnded('peer', 12_100, 17_100),
      advance(14_000),
    ],
    {
      answers: [{ phrases: long(4) }],
      points: { role: 'owner', lines: [slow(30_000)] },
    },
  ),
  speaker(
    'a bot speaker answers a point granted during its last phrase',
    'speech',
    [
      wake,
      advance(6_500),
      offerAt(6_500),
      advance(4_200),
      heldBy('peer', 10_600),
      advance(5_000),
      pointEnded('peer', 10_600, 15_600),
      advance(3_000),
    ],
    {
      answers: [{ phrases: long(2) }],
      points: { role: 'owner', lines: [slow(400)] },
    },
  ),
  speaker(
    'a bot speaker declines an offer made after its last phrase',
    'speech',
    [wake, advance(12_500), offerAt(12_500), advance(1_000)],
    { answers: [{ phrases: long(2) }], points: { role: 'owner' } },
  ),
  speaker(
    'a bot opponent offers a voiced question at its instant',
    'speech',
    [
      advance(23_500),
      heldBy('seat', 23_200),
      advance(2_000),
      { floor: { interjection: { phase: 'none' } } },
      advance(1_000),
    ],
    {
      opensExchange: false,
      points: { role: 'opponent', lines: [slow(2_000)] },
    },
  ),
  speaker(
    'a bot opponent skips an instant its question is not ready for',
    'speech',
    [advance(36_000)],
    {
      opensExchange: false,
      points: { role: 'opponent', lines: [slow(15_000)] },
    },
  ),
  speaker(
    'a bot restarted mid cross-examination answers the line it owes',
    'cross_ex',
    [wake, advance(3_000)],
    {
      answers: [{ phrases: two }],
      resumed: [
        { participantId: 'seat', endedAtMs: 1_000 },
        { participantId: 'peer', endedAtMs: 3_000 },
      ],
    },
  ),
  speaker(
    'a bot restarted mid cross-examination never asks its question again',
    'cross_ex',
    [wake, advance(3_000)],
    {
      answers: [{ phrases: two }],
      resumed: [
        { participantId: 'peer', endedAtMs: 1_000 },
        { participantId: 'seat', endedAtMs: 3_000 },
      ],
    },
  ),
  speaker(
    'a restarted speaker continues after its last whole phrase',
    'speech',
    [wake, advance(3_000)],
    {
      answers: [{ phrases: say('Three.', 'Four.') }],
      resumed: [{ participantId: 'seat', endedAtMs: 2_000 }],
    },
  ),
  speaker(
    'a speaker restarted mid point replies then continues',
    'speech',
    [wake, advance(2_000), pointEnded('peer', 0, 2_000), advance(14_000)],
    {
      answers: [{ phrases: long(2) }],
      resumed: [{ participantId: 'seat', endedAtMs: 0 }],
      points: {
        role: 'owner',
        floor: { interjection: { phase: 'speaking', who: 'peer', atMs: 0 } },
        lines: [slow(400)],
      },
    },
  ),
  speaker(
    'a bot restarted holding its point says its question and ends it',
    'speech',
    [advance(3_000)],
    {
      opensExchange: false,
      points: {
        role: 'opponent',
        floor: { interjection: { phase: 'speaking', who: 'seat', atMs: 0 } },
      },
    },
  ),
];

export const corpusScripts = (): readonly CorpusScript[] => [
  ...publisherCases,
  ...speakerCases,
  ...pointCases,
  ...SEEDS.map((seed) =>
    generatedPublisher(`generated publisher ${seed}`, drawsFrom(seed)),
  ),
  ...SEEDS.map((seed) =>
    generatedSpeaker(`generated speaker ${seed}`, drawsFrom(seed * 7919)),
  ),
  ...EXCHANGE_SEEDS.map((seed) =>
    generatedExchange(`generated exchange ${seed}`, drawsFrom(seed * 104729)),
  ),
];
