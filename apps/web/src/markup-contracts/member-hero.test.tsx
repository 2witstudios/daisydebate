import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { renderMarkup } from '../test-support/rendered/markup';
import { stageColourClasses } from '../ui/test-support/stage-palette';
import { MemberHero } from '../ui/dashboard/member-hero/member-hero';
import type { NextStep } from '../features/home/next-step';

setupRitewayBun();

const roomHref = `/rounds/${'a'.repeat(24)}/room`;

const hero = (step: NextStep) => (
  <MemberHero username="ada-byron" step={step} lobbyHref="/lobby" />
);

/**
 * The member hero's phone layout, its photograph and its button surfaces are
 * CSS contracts with no accessible equivalent: which breakpoint hides the
 * hero, which class keeps the phone's heading, the photograph's crop and the
 * secondary action's surface.
 */
describe('MemberHero markup', () => {
  test('on a phone a member with nothing waiting has no hero, only its heading', () => {
    const html = renderMarkup(hero({ kind: 'lobby' }));
    assert({
      given: 'a member whose next step is the Lobby, on a phone',
      should: 'hide the hero and keep a heading for screen readers',
      actual: [
        /<section class="[^"]*max-narrow:hidden/.test(html),
        /<h1 class="[^"]*hidden[^"]*max-narrow:block[^"]*sr-only|<h1 class="[^"]*sr-only[^"]*hidden[^"]*max-narrow:block/.test(
          html,
        ),
      ],
      expected: [true, true],
    });
  });

  test('on a phone any step beyond the Lobby keeps the hero', () => {
    const steps: readonly NextStep[] = [
      {
        kind: 'room',
        room: {
          id: 'b'.repeat(24),
          title: 'Tuesday night',
          phase: 'live',
          href: roomHref,
        },
      },
      {
        kind: 'invitation',
        invitation: {
          roomId: 'c'.repeat(24),
          title: 'Friday practice',
          inviter: 'grace',
          seat: 'side',
        },
      },
      {
        kind: 'result',
        round: {
          roundId: 'd'.repeat(24),
          completedAt: '2026-11-29T12:00:00.000Z',
          resolution: null,
          result: 'win',
        },
      },
      { kind: 'first-round', inviter: null },
    ];
    assert({
      given: 'a member holding a Room, invited, with a fresh result, or new',
      should: 'keep the hero and its way on, on a phone',
      actual: steps.map((step) =>
        renderMarkup(hero(step)).includes('max-narrow:hidden'),
      ),
      expected: [false, false, false, false],
    });
  });

  test('keeps the Home photograph, not the forest stage', () => {
    const html = renderMarkup(hero({ kind: 'lobby' }));
    assert({
      given: 'the member hero (ADR 0069: the stage is for video)',
      should: 'lay the Home photograph under the hero with no stage colour',
      actual: [
        /<img\b[^>]*\bobject-hero-photo\b/.test(html),
        stageColourClasses(html),
      ],
      expected: [true, []],
    });
  });

  test('gives its secondary action an opaque surface over the photograph', () => {
    const html = renderMarkup(hero({ kind: 'lobby' }));
    const newRoomTag =
      /<a [^>]*href="\/play\/room"[^>]*>/.exec(html)?.[0] ?? '';
    assert({
      given: 'a member hero laid over the Home photograph',
      should:
        'style New room on the raised surface, not the transparent outline that reads dark-on-dark',
      actual: [
        /\bbg-surface-raised\b/.test(newRoomTag),
        /\bbg-transparent\b/.test(newRoomTag),
      ],
      expected: [true, false],
    });
  });

  test('on a phone the line under the hero follows the hero', () => {
    const footnote = <p>Free to try: a Round analysis.</p>;
    const lineWrapper = (step: NextStep) =>
      /<div class="[^"]*\bmax-narrow:hidden\b[^"]*"><p>Free to try/.test(
        renderMarkup(
          <MemberHero
            username="ada-byron"
            step={step}
            lobbyHref="/lobby"
            footnote={footnote}
          />,
        ),
      );
    assert({
      given:
        'the trial line under a plain Lobby hero and under a first-round hero',
      should:
        'hide it on a phone with the plain hero and keep it with the first-round one',
      actual: [
        lineWrapper({ kind: 'lobby' }),
        lineWrapper({ kind: 'first-round', inviter: null }),
      ],
      expected: [true, false],
    });
  });

  test('a footnote with nothing to say leaves no gap', () => {
    const html = renderMarkup(
      <MemberHero
        username="ada-byron"
        step={{ kind: 'first-round', inviter: null }}
        lobbyHref="/lobby"
        footnote={<TrialLineNone />}
      />,
    );
    assert({
      given: 'a footnote that renders nothing under the hero',
      should: 'hide its empty wrapper, so the column keeps one gap',
      actual: /<div class="[^"]*\bempty:hidden\b[^"]*"><\/div>/.test(html),
      expected: true,
    });
  });
});

/** A footnote that, like a `none` trial line, renders nothing. */
function TrialLineNone() {
  return null;
}
