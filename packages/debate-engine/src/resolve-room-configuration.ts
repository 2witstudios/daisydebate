import {
  interjectionPolicyOf,
  timingRefusals,
  type InterjectionPolicy,
} from '@daisy/protocol/interjection';
import { formatDefinitionSchema } from '@daisy/protocol/format';
import { attendancePolicy } from './attendance';
import {
  resolvePreRoundPrep,
  resolveResolutionDraw,
} from './resolve-room-plan';
import {
  refusalOf,
  stepRefused,
  within,
  type ResolveRefusal,
  type ResolveRefusalKind,
  type Step,
} from './resolve-steps';
import type { FormatDefinition, RoundRules } from '@daisy/protocol/format';
import type { RoomConfig, RoomExecutionPlan } from '@daisy/protocol/room';

/**
 * The one compiler (ADR 0058): pure and total over two declared inputs. For
 * every valid (FormatDefinition, RoomConfig) pair it produces every field
 * the engine reads — no fallback, no default, no "if undefined then …" branch in
 * engine code. A value that cannot be resolved is a named refusal at
 * resolution time, never a silent default at run time. The ranked/casual
 * distinction is upstream: this function never sees competition_type,
 * format ids or the repository, only the definition and the config, which
 * is what keeps its refusal set closed and its totality provable.
 */

export type ResolveOutcome =
  | {
      readonly ok: true;
      /** Room-executed: what the Room runs before competition. */
      readonly roomPlan: RoomExecutionPlan;
      /** Round-executed: frozen onto `rounds.rules_snapshot`. */
      readonly rules: RoundRules;
    }
  | { readonly ok: false; readonly refusal: ResolveRefusal };

/** One step's outcome: a resolved value or a refusal. */
const refused = (
  kind: ResolveRefusalKind,
  message: string,
): ResolveOutcome => ({ ok: false, refusal: refusalOf(kind, message) });
/**
 * The rules' segment: the definition's identity verbatim, nothing else —
 * in particular never the definition's own `defaultDurationMs`, which is
 * compiler input, not resolved rules.
 */
const resolvedSegment = (
  segment: FormatDefinition['segments'][number],
  durationMs: number,
): RoundRules['segments'][number] => ({
  key: segment.key,
  label: segment.label,
  type: segment.type,
  speak: segment.speak,
  durationMs,
});

/**
 * Resolves one room configuration against one format definition. Every
 * field of the output traces to a declared input: segment identity is the
 * definition's verbatim, durations are the override within bounds else the
 * default, budgets and choices are the config's within the definition's
 * declared ranges, and a capability the definition nulls out has nothing
 * to resolve.
 */
type Interaction = RoundRules['interaction'];

/** Resolves the schedule: every segment's duration from override or default. */
function resolveSegments(
  definition: FormatDefinition,
  overrides: RoomConfig['speechTiming']['segmentDurationOverrides'],
): Step<RoundRules['segments']> {
  // An override naming no segment of this format is a typo, not a preference.
  for (const key of Object.keys(overrides))
    if (!definition.segments.some((segment) => segment.key === key))
      return stepRefused(
        'unknown-segment-key',
        `Override names unknown segment ${key}`,
      );
  const segments: RoundRules['segments'] = [];
  for (const segment of definition.segments) {
    const override = overrides[segment.key];
    if (override !== undefined) {
      const bounds =
        definition.configurable.timing.segmentDurationMs[segment.key]!;
      if (!within(override, bounds))
        return stepRefused(
          'out-of-range',
          `Segment ${segment.key} duration ${override}ms is outside ${bounds.min}-${bounds.max}ms`,
        );
      segments.push(resolvedSegment(segment, override));
      continue;
    }
    segments.push(resolvedSegment(segment, segment.defaultDurationMs));
  }
  return { ok: true, value: segments };
}

/** Resolves the engine-enforced in-round budget, or refuses. */
function resolveInRoundPrep(
  definition: FormatDefinition,
  config: RoomConfig,
): Step<RoundRules['inRoundPrep']> {
  if (!config.inRoundPrep.enabled) return { ok: true, value: null };
  const bounds = definition.configurable.inRoundPrep;
  if (bounds === null)
    return stepRefused(
      'capability-forbidden',
      'The format forbids in-round prep',
    );
  if (!within(config.inRoundPrep.budgetMsPerSide, bounds.budgetMsPerSide))
    return stepRefused(
      'out-of-range',
      `In-round prep ${config.inRoundPrep.budgetMsPerSide}ms per side is outside ${bounds.budgetMsPerSide.min}-${bounds.budgetMsPerSide.max}ms`,
    );
  const { expiresAtSegment } = bounds;
  // When prep may be spent is structure: the room chose only the budget.
  return {
    ok: true,
    value: {
      budgetMsPerSide: config.inRoundPrep.budgetMsPerSide,
      spendableBefore: bounds.spendableBefore,
      expiresAtSegment,
    },
  };
}

/**
 * Resolves the interjection policies (INTJ-1): one explicit choice for each
 * kind the format offers and none for any other, each enabled one with its
 * timings inside the offer's bounds, frozen with the offer's structure.
 */
function resolveInterjections(
  definition: FormatDefinition,
  config: RoomConfig,
): Step<Interaction['interjections']> {
  const offers = definition.configurable.interaction.interjections;
  const chosen = config.interjections;
  const policies: InterjectionPolicy[] = [];
  for (const setting of chosen)
    if (!offers.some((offer) => offer.kind === setting.kind))
      return stepRefused(
        'capability-forbidden',
        `The format takes no ${setting.kind} interjection`,
      );
  for (const offer of offers) {
    const setting = chosen.find((one) => one.kind === offer.kind);
    if (setting === undefined)
      return stepRefused(
        'invalid-choice',
        `A ${offer.kind} interjection choice is required`,
      );
    if (!setting.enabled) continue;
    const [refusal] = timingRefusals(setting, offer);
    if (refusal !== undefined)
      return stepRefused(
        'out-of-range',
        `The ${offer.kind} interjection's ${refusal.message}`,
      );
    policies.push(interjectionPolicyOf(offer, setting));
  }
  return { ok: true, value: policies };
}

/** Resolves the yield policy, or refuses when the choice is not permitted. */
function resolveYieldRule(
  definition: FormatDefinition,
  config: RoomConfig,
): Step<Interaction['yield']> {
  const capability = definition.configurable.interaction.yield;
  if (config.yielding === null)
    return capability === null
      ? { ok: true, value: null }
      : stepRefused('invalid-choice', 'A yielding choice is required');
  if (capability === null)
    return stepRefused('capability-forbidden', 'The format forbids yielding');
  if (!capability.enabledChoices.includes(config.yielding.allowed))
    return stepRefused(
      'invalid-choice',
      `Yielding ${config.yielding.allowed ? 'allowed' : 'disallowed'} is not a permitted choice`,
    );
  if (!capability.returnsTimeChoices.includes(config.yielding.returnsTime))
    return stepRefused(
      'invalid-choice',
      `Returning time on yield ${config.yielding.returnsTime ? 'enabled' : 'disabled'} is not a permitted choice`,
    );
  return {
    ok: true,
    value: {
      allowed: config.yielding.allowed,
      returnsTime: config.yielding.returnsTime,
    },
  };
}

/** Resolves the interaction rules: yield and interjections. */
function resolveInteraction(
  definition: FormatDefinition,
  config: RoomConfig,
): Step<Interaction> {
  const interjections = resolveInterjections(definition, config);
  if (!interjections.ok) return interjections;
  const yieldRule = resolveYieldRule(definition, config);
  if (!yieldRule.ok) return yieldRule;
  return {
    ok: true,
    value: {
      yield: yieldRule.value,
      interjections: interjections.value,
    },
  };
}

function invalidDefinition(
  definition: FormatDefinition,
): ResolveOutcome | null {
  if (definition.segments.some((segment) => !(segment.defaultDurationMs > 0)))
    return refused('incomplete-timing', 'A segment has no usable default');
  const expiresAt = definition.configurable.inRoundPrep?.expiresAtSegment;
  if (
    expiresAt &&
    !definition.segments.some((segment) => segment.key === expiresAt)
  )
    return refused('unknown-segment-key', 'Prep expires at an unknown segment');
  if (!formatDefinitionSchema.safeParse(definition).success)
    return refused(
      'invalid-definition',
      'The format definition is not executable',
    );
  return null;
}

export function resolveRoomConfiguration(
  definition: FormatDefinition,
  config: RoomConfig,
): ResolveOutcome {
  const invalid = invalidDefinition(definition);
  if (invalid) return invalid;
  const schedule = resolveSegments(
    definition,
    config.speechTiming.segmentDurationOverrides,
  );
  if (!schedule.ok) return schedule;
  const shortSpeech = schedule.value.find(
    (segment) =>
      segment.type === 'speech' &&
      segment.durationMs < attendancePolicy.graceMs,
  );
  if (shortSpeech)
    return refused(
      'out-of-range',
      `Speech ${shortSpeech.key} must cover ${attendancePolicy.graceMs}ms attendance grace`,
    );
  const preRoundPrep = resolvePreRoundPrep(definition, config);
  if (!preRoundPrep.ok) return preRoundPrep;
  const resolutionDraw = resolveResolutionDraw(definition, config);
  if (!resolutionDraw.ok) return resolutionDraw;
  const inRoundPrep = resolveInRoundPrep(definition, config);
  if (!inRoundPrep.ok) return inRoundPrep;
  if (
    !within(
      config.speechTiming.countdownMs,
      definition.configurable.timing.countdownMs,
    )
  )
    return refused(
      'out-of-range',
      `Countdown ${config.speechTiming.countdownMs}ms is outside ${definition.configurable.timing.countdownMs.min}-${definition.configurable.timing.countdownMs.max}ms`,
    );
  const interaction = resolveInteraction(definition, config);
  if (!interaction.ok) return interaction;
  return {
    ok: true,
    roomPlan: {
      preRoundPrep: preRoundPrep.value,
      resolutionDraw: resolutionDraw.value,
    },
    rules: {
      version: 3,
      sides: definition.sides,
      seats: definition.seats,
      outcome: definition.outcome,
      segments: schedule.value,
      inRoundPrep: inRoundPrep.value,
      countdownMs: config.speechTiming.countdownMs,
      interaction: interaction.value,
    },
  };
}
