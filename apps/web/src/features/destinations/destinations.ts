import { leaderboardDestinations } from '../leaderboard/actions';

/** The eight product destinations, in landing order. */
export const destinationSlugs = [
  'lobby',
  'watch',
  'judge',
  'tournaments',
  'seasons',
  'leaderboard',
  'train',
  'prep',
] as const;

export type DestinationSlug = (typeof destinationSlugs)[number];

/** What Home says about one destination. */
export type Destination = {
  readonly slug: DestinationSlug;
  readonly title: string;
  /** One line, shown on the landing tile. */
  readonly tagline: string;
};

/** Copy for every destination. Ranked play shares the normal Room lifecycle. */
export const destinations: Readonly<Record<DestinationSlug, Destination>> = {
  // The slug names the route it opens; the tile and rail call it Play.
  lobby: {
    slug: 'lobby',
    title: 'Play',
    tagline: 'Ranked and casual rooms.',
  },
  watch: {
    slug: 'watch',
    title: 'Watch',
    tagline: 'Live debates and recordings.',
  },
  judge: {
    slug: 'judge',
    title: 'Judge',
    tagline: 'Judge assigned debates.',
  },
  tournaments: {
    slug: 'tournaments',
    title: 'Tournaments',
    tagline: 'Weekly round robins to season championships.',
  },
  seasons: {
    slug: 'seasons',
    title: 'Seasons',
    tagline: 'Champions and standings.',
  },
  leaderboard: {
    slug: 'leaderboard',
    title: 'Leaderboard',
    tagline: 'The season ladder.',
  },
  train: {
    slug: 'train',
    title: 'Train',
    // Bot debates are no part of the offer (BCS-7) and Home shows no
    // Coming soon tag; Train itself answers per member (`bot-debates`).
    tagline: 'Practice rounds, unranked.',
  },
  prep: {
    slug: 'prep',
    title: 'Prep',
    tagline: 'Your documents, in one place, at Prep and in every Round.',
  },
};

/** Where a destination lives; Seasons lives under the Leaderboard. */
export const destinationHref = (slug: DestinationSlug): string =>
  slug === 'seasons' ? leaderboardDestinations.seasons : `/${slug}`;

/** Play: the Lobby, opened on the member's own standing lobby when there is one. */
export const playHref = (lobbyId: string | null): string =>
  lobbyId
    ? `${destinationHref('lobby')}?lobby=${encodeURIComponent(lobbyId)}`
    : destinationHref('lobby');
