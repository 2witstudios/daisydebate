import { assert, setupRitewayBun, test } from 'riteway/bun';
import { accessibleWithin } from '../../test-support/rendered/accessible';
import type * as Client from './round-voice-mount.test-support';

setupRitewayBun();

/**
 * The room's voice and the clock's marks in a mounted React realm, re-rendered
 * as a live Round re-renders them: what a screen reader's live regions hold
 * after each change, and where focus is.
 */
const mount = async () => {
  const { mountBrowserClient } =
    await import('../test-support/browser-client.test-support');
  return mountBrowserClient<typeof Client>(
    Bun.resolveSync('./round-voice-mount.test-support', import.meta.dir),
    { URL, performance, process: { env: { NODE_ENV: 'test' } } },
  );
};

test('the announcer says a new stage once, after the first render, and never moves focus (LAUNCH-12.2)', async () => {
  const client = await mount();
  try {
    const { act, createElement: h, root, sampleRound, RoundAnnouncer } = client;
    const page = (round: ReturnType<typeof sampleRound>, published: boolean) =>
      h(
        'div',
        null,
        h('textarea', { id: 'notes', 'aria-label': 'Notes' }),
        h(RoundAnnouncer, {
          round,
          publication: published ? 'published' : null,
        }),
      );
    await act(async () =>
      root.render(page(sampleRound('opponent-speaking', 'casual'), false)),
    );
    const voice = () =>
      client.container.querySelector('#round-announcer')?.textContent ?? null;
    const arrived = voice();
    const notes = client.browser.document.getElementById('notes');
    if (!(notes instanceof client.browser.HTMLTextAreaElement))
      throw new Error('The notes field did not render');
    notes.focus();
    await act(async () =>
      root.render(page(sampleRound('own-speech', 'casual'), true)),
    );
    const spoken = voice();
    await act(async () =>
      root.render(page(sampleRound('own-speech', 'casual'), true)),
    );
    assert({
      given:
        'a room arriving mid-speech, then the seat’s own speech opening while it types notes, then a re-render with nothing new',
      should:
        'say nothing on arrival, say the new speech and its live microphone once, keep focus in the notes, and say nothing more',
      actual: {
        arrived,
        spoken,
        after: voice(),
        focus: client.browser.document.activeElement?.id,
      },
      expected: {
        arrived: '',
        spoken: 'Your speech: Negative rebuttal. Your microphone is live.',
        after: 'Your speech: Negative rebuttal. Your microphone is live.',
        focus: 'notes',
      },
    });
  } finally {
    await client.act(async () => client.root.unmount());
    await client.browser.happyDOM.close();
  }
});

test('the clock’s marks keep one region while the clock comes and goes (LAUNCH-12.4)', async () => {
  const client = await mount();
  try {
    const { act, createElement: h, root, sampleRound, RoundControls } = client;
    const speech = sampleRound('own-speech', 'casual');
    const regions = () =>
      accessibleWithin(client.container as unknown as Element).all('status');
    await act(async () =>
      root.render(h(RoundControls, { round: { ...speech, clock: null } })),
    );
    const idle = regions();
    const idleText = idle.map((region) => region.textContent);
    await act(async () =>
      root.render(
        h(RoundControls, {
          round: {
            ...speech,
            clock: { kind: 'speech', label: 'NR', remainingMs: 45_000 },
          },
        }),
      ),
    );
    const marked = regions();
    assert({
      given: 'the controls with no clock, then a clock a minute from its end',
      should:
        'hold one empty marks region, then say the mark with the clock’s name in that same region',
      actual: {
        idle: idleText,
        marked: marked.map((region) => region.textContent),
        same: idle[0] === marked[0],
      },
      expected: {
        idle: [''],
        marked: ['NR: 1 minute left'],
        same: true,
      },
    });
  } finally {
    await client.act(async () => client.root.unmount());
    await client.browser.happyDOM.close();
  }
});
