import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import {
  rootTokens,
  schemeValue,
  type Scheme,
} from '../ui/test-support/globals-tokens';

setupRitewayBun();

/** WCAG 2.2 AA: body text 4.5:1, UI components and graphics 3:1. */
const TEXT = 4.5;
const UI = 3;

type Rgba = readonly [r: number, g: number, b: number, a: number];

const parseColor = (value: string): Rgba => {
  const hex = /^#([\da-f]{6})$/i.exec(value)?.[1];
  if (hex !== undefined) {
    const n = Number.parseInt(hex, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const rgba = /^rgba?\(([^)]+)\)$/.exec(value)?.[1];
  if (rgba !== undefined) {
    const [r = 0, g = 0, b = 0, a = 1] = rgba.split(',').map(Number);
    return [r, g, b, a];
  }
  throw new Error(`unsupported colour: ${value}`);
};

/** A translucent colour laid over an opaque one. */
const over = ([r, g, b, a]: Rgba, [br, bg, bb]: Rgba): Rgba => [
  r * a + br * (1 - a),
  g * a + bg * (1 - a),
  b * a + bb * (1 - a),
  1,
];

const channel = (value: number): number => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const luminance = ([r, g, b]: Rgba): number =>
  0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

const contrast = (a: Rgba, b: Rgba): number => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
};

/**
 * A declared pairing: `fg` drawn on `bg`, where `bg` may be a translucent
 * token laid over the opaque `base`.
 */
type Pair = {
  readonly fg: string;
  readonly bg: string;
  readonly base?: string;
  readonly min: number;
};

type Tokens = ReadonlyMap<string, string>;

const colourOf = (tokens: Tokens, name: string, scheme: Scheme): Rgba => {
  const value = tokens.get(name);
  if (value === undefined) throw new Error(`no token ${name}`);
  return parseColor(schemeValue(value, scheme));
};

const ratioOf = (tokens: Tokens, pair: Pair, scheme: Scheme): number => {
  const bg = colourOf(tokens, pair.bg, scheme);
  const backdrop =
    pair.base === undefined
      ? bg
      : over(bg, colourOf(tokens, pair.base, scheme));
  return contrast(over(colourOf(tokens, pair.fg, scheme), backdrop), backdrop);
};

/** Every pairing below its minimum, in either scheme, with its ratio. */
const failingPairs = (tokens: Tokens, pairs: readonly Pair[]) =>
  (['light', 'dark'] as const).flatMap((scheme) =>
    pairs
      .map((pair) => ({ pair, ratio: ratioOf(tokens, pair, scheme) }))
      .filter(({ pair, ratio }) => ratio < pair.min)
      .map(
        ({ pair, ratio }) =>
          `${scheme}: ${pair.fg} on ${pair.bg}${pair.base ? ` over ${pair.base}` : ''} is ${ratio.toFixed(2)}, needs ${pair.min}`,
      ),
  );

const pageSurfaces = [
  '--background',
  '--surface',
  '--surface-raised',
  '--surface-overlay',
  '--surface-sunken',
] as const;

const on = (
  fgs: readonly string[],
  bgs: readonly string[],
  min: number,
): readonly Pair[] => fgs.flatMap((fg) => bgs.map((bg) => ({ fg, bg, min })));

/**
 * The declared pairings: every place a text or UI token is drawn on a
 * surface in the app (`text-ink-faint` on `bg-surface-sunken`, the
 * `bg-live-soft text-live` badge, the accent button's ink). A new pairing in
 * markup is declared here.
 */
const declaredPairs: readonly Pair[] = [
  ...on(['--text', '--text-muted', '--text-faint'], pageSurfaces, TEXT),
  // Links, accent labels, status and honour text sit on the page's cards.
  ...on(
    ['--accent', '--accent-strong', '--live', '--gold', '--tier-diamond'],
    ['--background', '--surface', '--surface-raised'],
    TEXT,
  ),
  { fg: '--accent-text', bg: '--accent', min: TEXT },
  // Home's notes.
  ...on(
    ['--note-ink', '--note-ink-muted'],
    ['--note-yellow', '--note-sage'],
    TEXT,
  ),
  { fg: '--accent-text', bg: '--accent-strong', min: TEXT },
  // Tinted badges and the active nav item.
  ...on(['--accent', '--accent-strong'], ['--accent-soft'], TEXT).flatMap(
    (pair) =>
      ['--surface', '--surface-raised'].map((base) => ({ ...pair, base })),
  ),
  // Messages' active rows, hovered messages and the reader's reaction pills.
  ...on(['--text', '--text-muted'], ['--accent-soft'], TEXT).flatMap((pair) =>
    ['--surface', '--surface-raised'].map((base) => ({ ...pair, base })),
  ),
  { fg: '--live', bg: '--live-soft', base: '--surface', min: TEXT },
  // The area hues (ADR 0051): ink on the page's cards, and on its own tint.
  ...on(
    ['--hue-clay', '--hue-sky', '--hue-teal', '--hue-plum'],
    ['--background', '--surface', '--surface-raised'],
    TEXT,
  ),
  // A solid hue disc carries the page background as its icon colour.
  ...on(
    ['--background'],
    ['--hue-clay', '--hue-sky', '--hue-teal', '--hue-plum', '--gold'],
    TEXT,
  ),
  // A side chip sits on the page itself in the round bar (LAUNCH-12.5).
  ...(['clay', 'sky', 'teal', 'plum'] as const).flatMap((hue) =>
    ['--background', '--surface', '--surface-raised'].map((base) => ({
      fg: `--hue-${hue}`,
      bg: `--hue-${hue}-soft`,
      base,
      min: TEXT,
    })),
  ),
  { fg: '--gold', bg: '--gold-soft', base: '--surface', min: TEXT },
  // Tinted cards on the page (accent, clay and the champion card's gold), with
  // page ink and, on clay, the primary button.
  ...on(
    ['--text', '--text-muted'],
    ['--accent-soft', '--hue-clay-soft', '--gold-soft'],
    TEXT,
  ).map((pair) => ({ ...pair, base: '--background' })),
  { fg: '--gold', bg: '--gold-soft', base: '--background', min: TEXT },
  { fg: '--accent', bg: '--hue-clay-soft', base: '--background', min: UI },
  // The member's Room on the rooms hue (teal, ADR 0051): the shell's Return
  // to room bar and the pinned Your room card, with page ink, the primary
  // button and the phase dot.
  ...on(['--text', '--text-muted'], ['--hue-teal-soft'], TEXT).map((pair) => ({
    ...pair,
    base: '--background',
  })),
  ...on(['--accent', '--online', '--live'], ['--hue-teal-soft'], UI).map(
    (pair) => ({ ...pair, base: '--background' }),
  ),
  // The ballot's "Submitting opens in…" notice on the page: page ink and
  // the large sky countdown on the sky tint.
  ...on(['--text', '--text-muted'], ['--hue-sky-soft'], TEXT).map((pair) => ({
    ...pair,
    base: '--background',
  })),
  { fg: '--hue-sky', bg: '--hue-sky-soft', base: '--background', min: UI },
  // The fill bar: the accent fill against its track.
  { fg: '--accent', bg: '--border-strong', min: UI },
  // The stage is forest in both schemes and carries its own ink.
  ...on(['--stage-text', '--stage-text-muted'], ['--surface-stage'], TEXT),
  // The broadcast frame: names, side labels and the speaking mark around the tiles,
  // seat states inside an idle tile, the branding bar, and the slate's labels.
  ...on(
    ['--stage-text', '--stage-text-muted', '--stage-accent', '--yolk'],
    ['--stage-frame'],
    TEXT,
  ),
  ...on(
    ['--stage-text-muted', '--yolk'],
    ['--stage-tile', '--stage-tile-idle'],
    TEXT,
  ),
  ...on(['--stage-text', '--stage-text-muted'], ['--stage-footer'], TEXT),
  { fg: '--stage-accent-strong', bg: '--surface-stage', min: TEXT },
  { fg: '--stage-accent-text', bg: '--stage-accent', min: TEXT },
  { fg: '--stage-accent-text', bg: '--stage-accent-strong', min: TEXT },
  { fg: '--text-on-media', bg: '--scrim', min: TEXT },
  // UI: the focus ring, line-art glyphs, presence and live dots, the accent
  // button against the page, and the stage button against the stage.
  ...on(['--accent', '--glyph', '--online', '--live'], pageSurfaces, UI),
  { fg: '--stage-accent', bg: '--surface-stage', min: UI },
  // The primary mark's cardinal petals and the opposing pair's forest petal
  // must read on the page in both schemes.
  ...on(['--forest', '--mark-cardinal'], ['--background', '--surface'], UI),
];

describe('palette contrast', () => {
  test('meets WCAG AA for every declared pair in both schemes', () => {
    assert({
      given: 'each declared text and UI pairing in the light and dark schemes',
      should: 'reach 4.5:1 for text and 3:1 for UI',
      actual: failingPairs(rootTokens(), declaredPairs),
      expected: [],
    });
  });

  test('fails when a token regresses', () => {
    const tokens = new Map(rootTokens());
    tokens.set('--text-faint', 'light-dark(#c9c4b6, #2a3a30)');
    assert({
      given: 'a faint ink moved close to its surfaces in both schemes',
      should: 'report the failing pairs',
      actual: failingPairs(tokens, [
        { fg: '--text-faint', bg: '--background', min: TEXT },
      ]).map((failure) => failure.split(' is ')[0]),
      expected: [
        'light: --text-faint on --background',
        'dark: --text-faint on --background',
      ],
    });
  });

  test('measures known WCAG ratios', () => {
    const [white, black, grey] = ['#ffffff', '#000000', '#767676'].map(
      parseColor,
    ) as [Rgba, Rgba, Rgba];
    assert({
      given: 'black on white, mid grey on white, and half-transparent black',
      should: 'give 21, the 4.54 AA threshold grey, and a composited grey',
      actual: [
        contrast(black, white).toFixed(2),
        contrast(grey, white).toFixed(2),
        over(parseColor('rgba(0, 0, 0, 0.5)'), white).map(Math.round),
      ],
      expected: ['21.00', '4.54', [128, 128, 128, 1]],
    });
  });
});

describe('brand primitives', () => {
  test('declares the board palette and the stage, with no emerald left', () => {
    const tokens = rootTokens();
    assert({
      given: 'the root tokens',
      should:
        'define forest, sage, deep sage, cream, butter and the stage, and no surface-emerald',
      actual: [
        [
          '--forest',
          '--sage',
          '--sage-deep',
          '--cream',
          '--butter',
          '--surface-stage',
        ].filter((name) => !tokens.has(name)),
        tokens.has('--surface-emerald'),
      ],
      expected: [[], false],
    });
  });

  test('keeps the board values in light, and dark as the forest scheme', () => {
    const tokens = rootTokens();
    const light = (name: string) =>
      schemeValue(tokens.get(name) ?? '', 'light').toUpperCase();
    assert({
      given: 'the light side of each primitive and the page background',
      should: 'match the board and read cream in light and forest in dark',
      actual: [
        ['--forest', '--sage', '--sage-deep', '--cream', '--butter'].map(light),
        light('--background'),
        schemeValue(tokens.get('--background') ?? '', 'dark').toUpperCase(),
        light('--accent'),
        schemeValue(tokens.get('--accent') ?? '', 'dark').toUpperCase(),
      ],
      expected: [
        ['#173B2A', '#A7C09C', '#7E9C79', '#F5F0E4', '#F7DA8C'],
        '#F5F0E4',
        '#0D1812',
        '#173B2A',
        '#A7C09C',
      ],
    });
  });
});
