import { canonicalJson } from '@daisy/seeded-random';
import { interjectionKinds, policyOfKind } from '@daisy/protocol/interjection';
import type {
  FormatChange,
  FormatStanding,
} from '@daisy/protocol/format-standing';
import type { FormatDefinition, RoundRules } from '@daisy/protocol/format';
import type { FormatSettings } from '@daisy/protocol/format-settings';
import type { RoomConfig, RoomExecutionPlan } from '@daisy/protocol/room';
import { freezeRoomExecutionPlan } from '@daisy/protocol/room';
import { sideKeysOf } from '@daisy/protocol/format-seating';
import { resolveRoomConfiguration } from './resolve-room-configuration';

type ActiveFormat = {
  readonly formatId: string;
  readonly formatVersion: number;
  readonly definition: FormatDefinition;
  readonly config: RoomConfig;
};

/** The catalog preset a room started from, with the definition it pins. */
export type StandingBasis = {
  readonly formatId: string;
  readonly presetVersion: number;
  readonly formatVersion: number;
  readonly role: 'standard' | 'template';
  readonly definition: FormatDefinition;
  /** The preset's format settings; a room's config embeds them (ISSUE-775). */
  readonly config: FormatSettings;
};

type Compiled = {
  readonly rules: RoundRules;
  readonly plan: RoomExecutionPlan;
};

const compile = (
  definition: FormatDefinition,
  config: RoomConfig,
): Compiled | null => {
  const outcome = resolveRoomConfiguration(definition, config);
  return outcome.ok ? { rules: outcome.rules, plan: outcome.roomPlan } : null;
};

/**
 * Equal values, whatever their key order: a basis read back from jsonb lists
 * an object's keys shortest first, and a record (TAB-6.2's side counts) keeps
 * that order through its schema, so only canonical JSON compares them.
 */
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

type SeatGroup = Extract<FormatChange, { kind: 'seats' }>['of'];

/** Each seat group's count: every side either format declares, then the unsided kinds. */
const seatGroups = (from: RoundRules, to: RoundRules) => {
  const sides = [...new Set([...sideKeysOf(from), ...sideKeysOf(to)])].map(
    (side): SeatGroup => ({ kind: 'side', side }),
  );
  const kinds = (['speaker', 'judge', 'moderator'] as const).map(
    (kind): SeatGroup => ({ kind }),
  );
  return [...sides, ...kinds];
};
const countOf = (rules: RoundRules, group: SeatGroup): number => {
  switch (group.kind) {
    case 'side':
      return rules.seats.sides[group.side] ?? 0;
    case 'speaker':
      return rules.seats.speakers;
    case 'judge':
      return rules.seats.judges;
    case 'moderator':
      return rules.seats.moderators;
  }
};

function segmentChanges(from: RoundRules, to: RoundRules): FormatChange[] {
  const fromKeys = from.segments.map((s) => s.key);
  const toKeys = to.segments.map((s) => s.key);
  // Each segment both formats keep, with its rule on either side.
  const kept = to.segments.flatMap((toSegment) => {
    const fromSegment = from.segments.find((s) => s.key === toSegment.key);
    return fromSegment === undefined
      ? []
      : [{ key: toSegment.key, from: fromSegment, to: toSegment }];
  });
  const keptKeys = kept.map((pair) => pair.key);
  // Position counts among kept segments only, so removing or adding one
  // never marks every later segment as changed.
  const identity = (
    rules: RoundRules,
    segment: RoundRules['segments'][number],
  ) => {
    const order = rules.segments
      .map((s) => s.key)
      .filter((k) => keptKeys.includes(k))
      .indexOf(segment.key);
    return [order, segment.label, segment.type, segment.speak];
  };
  const structure = {
    kind: 'segments' as const,
    added: toKeys.filter((key) => !fromKeys.includes(key)),
    removed: fromKeys.filter((key) => !toKeys.includes(key)),
    changed: kept
      .filter((pair) => !same(identity(from, pair.from), identity(to, pair.to)))
      .map((pair) => pair.key),
  };
  const durations = kept.flatMap(
    ({ key, from: fromSegment, to: toSegment }) => {
      const fromMs = fromSegment.durationMs;
      const toMs = toSegment.durationMs;
      return fromMs === toMs
        ? []
        : [{ kind: 'segment-duration' as const, key, fromMs, toMs }];
    },
  );
  const restructured =
    structure.added.length +
      structure.removed.length +
      structure.changed.length >
    0;
  return [...(restructured ? [structure] : []), ...durations];
}

/** Every rule that differs between two compiled formats, in a stable order. */
function changesBetween(from: Compiled, to: Compiled): FormatChange[] {
  const seats = seatGroups(from.rules, to.rules).flatMap((of) =>
    countOf(from.rules, of) === countOf(to.rules, of)
      ? []
      : [
          {
            kind: 'seats' as const,
            of,
            from: countOf(from.rules, of),
            to: countOf(to.rules, of),
          },
        ],
  );
  const prepMs = (rules: RoundRules) =>
    rules.inRoundPrep?.budgetMsPerSide ?? null;
  const preRoundMs = (plan: RoomExecutionPlan) =>
    plan.preRoundPrep.enabled ? plan.preRoundPrep.durationMs : null;
  const scalar: FormatChange[] = [
    {
      kind: 'countdown',
      fromMs: from.rules.countdownMs,
      toMs: to.rules.countdownMs,
    },
    {
      kind: 'in-round-prep',
      fromMs: prepMs(from.rules),
      toMs: prepMs(to.rules),
    },
    {
      kind: 'pre-round-prep',
      fromMs: preRoundMs(from.plan),
      toMs: preRoundMs(to.plan),
    },
    ...interjectionKinds.map((interjection) => ({
      kind: 'interjection' as const,
      interjection,
      from: policyOfKind(from.rules.interaction.interjections, interjection),
      to: policyOfKind(to.rules.interaction.interjections, interjection),
    })),
    {
      kind: 'yield',
      from: from.rules.interaction.yield,
      to: to.rules.interaction.yield,
    },
    {
      kind: 'resolution-draw',
      from: freezeRoomExecutionPlan(from.plan).resolutionDraw,
      to: freezeRoomExecutionPlan(to.plan).resolutionDraw,
    },
  ].filter((change) =>
    'fromMs' in change
      ? change.fromMs !== change.toMs
      : !same(change.from, change.to),
  ) as FormatChange[];
  return [...seats, ...segmentChanges(from.rules, to.rules), ...scalar];
}

/** Custom, based on the basis, with these changes. */
const custom = (
  basis: StandingBasis,
  changes: readonly FormatChange[],
): FormatStanding => ({
  kind: 'custom',
  basis: { formatId: basis.formatId, role: basis.role },
  changes: [...changes],
});

/** The standing of a room whose rules equal its basis's: Standard for a standard. */
const unchangedStanding = (basis: StandingBasis): FormatStanding =>
  basis.role === 'standard'
    ? { kind: 'standard', formatId: basis.formatId }
    : custom(basis, []);

/**
 * Whether a room still runs its standard format, derived and never stored.
 * Standard needs a standard basis, the same format identity and revision,
 * and the same compiled rules and room plan, so an override equal to the
 * default stays Standard. A room whose definition and config are the
 * basis's own is answered without compiling: the basis compiled when the
 * selection policy chose it. A template basis is always Custom, and a room
 * with no basis is plain Custom.
 */
export function formatStanding({
  active,
  basis,
}: {
  readonly active: ActiveFormat;
  readonly basis: StandingBasis | null;
}): FormatStanding {
  if (!basis) return { kind: 'custom', basis: null, changes: [] };
  const sameIdentity =
    active.formatId === basis.formatId &&
    active.formatVersion === basis.formatVersion;
  // Every read of an untouched room (each countdown reread included).
  if (
    sameIdentity &&
    same(active.definition, basis.definition) &&
    same(active.config, basis.config)
  )
    return unchangedStanding(basis);
  const from = compile(basis.definition, basis.config);
  const to = compile(active.definition, active.config);
  if (!from || !to) return custom(basis, []);
  return sameIdentity && same(from, to)
    ? unchangedStanding(basis)
    : custom(basis, changesBetween(from, to));
}
