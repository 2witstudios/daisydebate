import { z } from 'zod';
import { instantMs } from '@daisy/clock/instant';
import { idSchema } from './primitives';
import type { SideKey } from './seats';

/**
 * Interjections (ADR 0937, DEC-503): someone without the floor asks for it, a
 * rule decides who answers, and a yes opens a shared microphone for a set
 * time. Points of information, a moot bench's questions and a raised hand are
 * the three kinds of the one feature. A format offers at most one policy per
 * kind; a Room turns each on or off within the format's bounds; the rules
 * freeze the enabled ones whole.
 */
export const interjectionKinds = ['poi', 'bench', 'hand'] as const;
export const interjectionKindSchema = z.enum(interjectionKinds);
export type InterjectionKind = (typeof interjectionKinds)[number];

/**
 * Who may ask. `other-side` is a debater of a side other than the floor
 * owner's (any other debater in an unsided format); `other-bench` compares
 * benches instead (British Parliamentary); `judges` and `non-debaters` are
 * seated judges (DEC-522: the moderator grants and never asks).
 */
const requesters = [
  'other-side',
  'other-bench',
  'judges',
  'non-debaters',
] as const;
export type InterjectionRequester = (typeof requesters)[number];

/** Which segments take requests: one-speaker speeches, every speech, or every segment. */
const coverages = ['one-speaker-speeches', 'speeches', 'all-segments'] as const;
export type InterjectionCoverage = (typeof coverages)[number];

/** Who answers: the segment's scheduled seat, the moderator, or nobody (granted at once). */
const granters = ['speaker', 'moderator', 'auto'] as const;
export type InterjectionGranter = (typeof granters)[number];

/** Whether the speech clock runs on while an interjection speaks (DEC-523: only a bench stops it). */
const clocks = ['runs', 'stops'] as const;

const segmentKeySchema = z.string().trim().min(1).max(8);

/** What a policy is, whatever its timings: fixed by the format, never a Room's choice. */
const structureFields = {
  kind: interjectionKindSchema,
  from: z.enum(requesters),
  in: z.enum(coverages),
  /** Segments that take no requests of this kind (ISSUE-1541): keys the format declares. */
  except: z
    .array(segmentKeySchema)
    .max(64)
    .readonly()
    .refine((keys) => new Set(keys).size === keys.length, {
      message: 'An excluded segment is listed once',
    }),
  grant: z.enum(granters),
  clock: z.enum(clocks),
};

/** The timings a Room chooses inside the format's bounds. */
const timingFields = {
  /** An interjection gives the floor back by itself after this long. */
  maxDurationMs: z.int().positive(),
  /** No request before this much of the segment has run. */
  protectedStartMs: z.int().min(0),
  /** No request, nor grant, once this little of the segment is left. */
  protectedEndMs: z.int().min(0),
  /** An unanswered request sits down after this long; null exactly under auto grant. */
  requestLapseMs: z.int().positive().nullable(),
  /** After a decline, a withdrawal or a lapse, the seat waits this long to ask again. */
  requestCooldownMs: z.int().min(0),
};
type Timing = {
  readonly maxDurationMs: number;
  readonly protectedStartMs: number;
  readonly protectedEndMs: number;
  readonly requestLapseMs: number | null;
  readonly requestCooldownMs: number;
};
type Bound = { readonly min: number; readonly max: number };
type TimingBounds = {
  readonly [K in keyof Timing]: K extends 'requestLapseMs'
    ? Bound | null
    : Bound;
};

/** One frozen policy: what the rules carry for an enabled kind. */
export const interjectionPolicySchema = z.strictObject({
  ...structureFields,
  ...timingFields,
});
export type InterjectionPolicy = z.infer<typeof interjectionPolicySchema>;

const boundSchema = z
  .strictObject({ min: z.int().min(0), max: z.int().min(0) })
  .refine((bound) => bound.min <= bound.max, 'Minimum must not exceed maximum');

/** What a format offers of one kind: its structure, and a bound for each timing. */
export const interjectionOfferSchema = z.strictObject({
  ...structureFields,
  maxDurationMs: boundSchema,
  protectedStartMs: boundSchema,
  protectedEndMs: boundSchema,
  requestLapseMs: boundSchema.nullable(),
  requestCooldownMs: boundSchema,
});
export type InterjectionOffer = z.infer<typeof interjectionOfferSchema>;

/** A Room's choice for one offered kind: declined, or taken with these timings. */
export const interjectionSettingSchema = z.discriminatedUnion('enabled', [
  z.strictObject({ kind: interjectionKindSchema, enabled: z.literal(false) }),
  z.strictObject({
    kind: interjectionKindSchema,
    enabled: z.literal(true),
    ...timingFields,
  }),
]);
export type InterjectionSetting = z.infer<typeof interjectionSettingSchema>;

/** A list holding at most one entry per kind. */
export const oncePerKind = <T extends z.ZodType<{ readonly kind: string }>>(
  entry: T,
) =>
  z
    .array(entry)
    .max(interjectionKinds.length)
    .readonly()
    .refine(
      (entries) =>
        new Set(entries.map((one) => one.kind)).size === entries.length,
      { message: 'A format has at most one policy per kind' },
    );

/**
 * Daisy's bounds per kind (DEC-504): a point lasts 5 to 30 seconds, a bench
 * question 10 seconds to five minutes, a hand 10 seconds to two minutes;
 * protected time is a point's alone, up to two minutes at either end; a
 * request lapses after 5 to 30 seconds, and a cooldown is at most 30.
 */
export const interjectionBounds = {
  poi: {
    maxDurationMs: { min: 5_000, max: 30_000 },
    protectedStartMs: { min: 0, max: 120_000 },
    protectedEndMs: { min: 0, max: 120_000 },
    requestLapseMs: { min: 5_000, max: 30_000 },
    requestCooldownMs: { min: 0, max: 30_000 },
  },
  bench: {
    maxDurationMs: { min: 10_000, max: 300_000 },
    protectedStartMs: { min: 0, max: 0 },
    protectedEndMs: { min: 0, max: 0 },
    requestLapseMs: { min: 5_000, max: 30_000 },
    requestCooldownMs: { min: 0, max: 30_000 },
  },
  hand: {
    maxDurationMs: { min: 10_000, max: 120_000 },
    protectedStartMs: { min: 0, max: 0 },
    protectedEndMs: { min: 0, max: 0 },
    requestLapseMs: { min: 5_000, max: 30_000 },
    requestCooldownMs: { min: 0, max: 30_000 },
  },
} as const satisfies Record<
  InterjectionKind,
  { readonly [K in keyof Timing]: Bound }
>;

type Structure = Pick<
  InterjectionPolicy,
  'kind' | 'from' | 'in' | 'except' | 'grant' | 'clock'
>;

/**
 * The defaults (DEC-504). A point: the other side (the other bench where the
 * format has benches), in one-speaker speeches, granted by the speaker, 15 s,
 * 60 s protected at each end, a 10 s lapse and a 5 s cooldown. A bench:
 * judges, in every speech, granted at once, 120 s. A hand: seated judges, in
 * every segment, granted by the moderator, 60 s, a 30 s lapse and a 10 s
 * cooldown. Every clock runs.
 */
export const interjectionDefaults = {
  poi: {
    kind: 'poi',
    from: 'other-side',
    in: 'one-speaker-speeches',
    except: [],
    grant: 'speaker',
    clock: 'runs',
    maxDurationMs: 15_000,
    protectedStartMs: 60_000,
    protectedEndMs: 60_000,
    requestLapseMs: 10_000,
    requestCooldownMs: 5_000,
  },
  bench: {
    kind: 'bench',
    from: 'judges',
    in: 'speeches',
    except: [],
    grant: 'auto',
    clock: 'runs',
    maxDurationMs: 120_000,
    protectedStartMs: 0,
    protectedEndMs: 0,
    requestLapseMs: null,
    requestCooldownMs: 0,
  },
  hand: {
    kind: 'hand',
    from: 'non-debaters',
    in: 'all-segments',
    except: [],
    grant: 'moderator',
    clock: 'runs',
    maxDurationMs: 60_000,
    protectedStartMs: 0,
    protectedEndMs: 0,
    requestLapseMs: 30_000,
    requestCooldownMs: 10_000,
  },
} as const satisfies Record<InterjectionKind, InterjectionPolicy>;

/** A policy's timings alone, as a Room's enabled setting carries them. */
export const timingOf = (timing: Timing): Timing => ({
  maxDurationMs: timing.maxDurationMs,
  protectedStartMs: timing.protectedStartMs,
  protectedEndMs: timing.protectedEndMs,
  requestLapseMs: timing.requestLapseMs,
  requestCooldownMs: timing.requestCooldownMs,
});

/**
 * The offer a format makes of a kind: this structure, and every timing free
 * within Daisy's bounds for the kind (a lapse only where someone answers).
 */
export const interjectionOfferOf = (
  structure: Structure,
): InterjectionOffer => {
  const bounds = interjectionBounds[structure.kind];
  return {
    ...structure,
    maxDurationMs: bounds.maxDurationMs,
    protectedStartMs: bounds.protectedStartMs,
    protectedEndMs: bounds.protectedEndMs,
    requestLapseMs: structure.grant === 'auto' ? null : bounds.requestLapseMs,
    requestCooldownMs: bounds.requestCooldownMs,
  };
};

/** The enabled setting a Room starts from for an offered kind: the defaults, fitted to the offer. */
export const defaultSettingFor = (
  offer: InterjectionOffer,
): Extract<InterjectionSetting, { enabled: true }> => {
  const defaults = interjectionDefaults[offer.kind];
  const clamp = (value: number, bound: Bound) =>
    Math.min(bound.max, Math.max(bound.min, value));
  return {
    kind: offer.kind,
    enabled: true,
    maxDurationMs: clamp(defaults.maxDurationMs, offer.maxDurationMs),
    protectedStartMs: clamp(defaults.protectedStartMs, offer.protectedStartMs),
    protectedEndMs: clamp(defaults.protectedEndMs, offer.protectedEndMs),
    requestLapseMs:
      offer.requestLapseMs === null
        ? null
        : clamp(
            defaults.requestLapseMs ?? offer.requestLapseMs.min,
            offer.requestLapseMs,
          ),
    requestCooldownMs: clamp(
      defaults.requestCooldownMs,
      offer.requestCooldownMs,
    ),
  };
};

/** The policy an offer and a Room's enabled setting freeze into. */
export const interjectionPolicyOf = (
  offer: InterjectionOffer,
  setting: Extract<InterjectionSetting, { enabled: true }>,
): InterjectionPolicy => ({
  kind: offer.kind,
  from: offer.from,
  in: offer.in,
  except: offer.except,
  grant: offer.grant,
  clock: offer.clock,
  ...timingOf(setting),
});

/** The facts a policy is checked against: who sits, and which segments exist. */
type InterjectionSeating = {
  readonly sides: readonly {
    readonly key: SideKey;
    readonly bench?: string | undefined;
  }[];
  readonly seats: {
    readonly judges: number;
    readonly moderators: number;
  };
  readonly segmentKeys: readonly string[];
};

/** Who may ask for each kind: a point is a debater's, a bench and a hand are judges' (DEC-522). */
const requestersOf: Readonly<
  Record<InterjectionKind, readonly InterjectionRequester[]>
> = {
  poi: ['other-side', 'other-bench'],
  bench: ['judges'],
  hand: ['non-debaters'],
};

/**
 * Why one kind's structure cannot run in this format, as messages keyed by
 * the field at fault. One rule for a definition's offers and a ruleset's
 * policies alike.
 */
export const interjectionStructureRefusals = (
  policy: Structure & {
    readonly requestLapseMs: unknown;
  },
  seating: InterjectionSeating,
): readonly { readonly field: string; readonly message: string }[] => {
  const refusals: { field: string; message: string }[] = [];
  const refuse = (field: string, message: string) =>
    refusals.push({ field, message });
  if (!requestersOf[policy.kind].includes(policy.from))
    refuse('from', `A ${policy.kind} is not asked by ${policy.from}`);
  const benched = seating.sides.some((side) => side.bench !== undefined);
  if (policy.from === 'other-bench' && !benched)
    refuse('from', 'Asking from the other bench needs benches');
  if (
    (policy.from === 'judges' || policy.from === 'non-debaters') &&
    seating.seats.judges === 0
  )
    refuse('from', 'Only a format with a judge seat lets judges ask');
  if (policy.grant === 'moderator' && seating.seats.moderators === 0)
    refuse('grant', 'A moderator grants only where a moderator sits');
  if (policy.clock === 'stops' && policy.kind !== 'bench')
    refuse('clock', 'Only a bench question stops the clock');
  if ((policy.grant === 'auto') !== (policy.requestLapseMs === null))
    refuse(
      'requestLapseMs',
      'A request lapses exactly when someone must answer it',
    );
  for (const key of policy.except)
    if (!seating.segmentKeys.includes(key))
      refuse('except', `An excluded segment ${key} is not declared`);
  return refusals;
};

/** Whether `value` lies inside `bound`. */
const within = (value: number, bound: Bound) =>
  value >= bound.min && value <= bound.max;

/** Whether an offer's bounds lie inside Daisy's for its kind. */
export const offerBoundRefusals = (
  offer: InterjectionOffer,
): readonly { readonly field: string; readonly message: string }[] => {
  const daisy = interjectionBounds[offer.kind];
  const fields = [
    'maxDurationMs',
    'protectedStartMs',
    'protectedEndMs',
    'requestLapseMs',
    'requestCooldownMs',
  ] as const;
  return fields.flatMap((field) => {
    const bound = offer[field];
    return bound === null ||
      (within(bound.min, daisy[field]) && within(bound.max, daisy[field]))
      ? []
      : [
          {
            field,
            message: `A ${offer.kind} ${field} must lie within ${daisy[field].min}-${daisy[field].max}ms`,
          },
        ];
  });
};

/** Whether a policy's timings lie inside Daisy's bounds for its kind. */
export const policyTimingRefusals = (
  policy: Timing & { readonly kind: InterjectionKind },
): readonly { readonly field: string; readonly message: string }[] => {
  const bounds = interjectionBounds[policy.kind];
  // Whether a lapse exists at all is the structure's rule; here, only its length.
  return timingRefusals(policy, {
    ...bounds,
    requestLapseMs:
      policy.requestLapseMs === null ? null : bounds.requestLapseMs,
  });
};

/** Whether timings lie inside these bounds; a null lapse bound admits only a null lapse. */
export const timingRefusals = (
  timing: Timing,
  bounds: TimingBounds,
): readonly { readonly field: string; readonly message: string }[] => {
  const fields = [
    'maxDurationMs',
    'protectedStartMs',
    'protectedEndMs',
    'requestLapseMs',
    'requestCooldownMs',
  ] as const;
  return fields.flatMap((field) => {
    const value = timing[field];
    const bound = bounds[field];
    if (bound === null)
      return value === null
        ? []
        : [{ field, message: 'This interjection takes no request lapse' }];
    if (value === null)
      return [{ field, message: 'This interjection needs a request lapse' }];
    return within(value, bound)
      ? []
      : [
          {
            field,
            message: `${field} ${value}ms is outside ${bound.min}-${bound.max}ms`,
          },
        ];
  });
};

/** One seat asking for the floor, stamped by database time (INTJ-2). */
const requestSchema = z.strictObject({
  participant_id: idSchema,
  kind: interjectionKindSchema,
  requested_at: z.iso.datetime(),
});

const uniqueSeats = (
  requests: readonly { readonly participant_id: string }[],
) =>
  new Set(requests.map((one) => one.participant_id)).size === requests.length;

/**
 * A live segment's interjection (INTJ-2): nobody asking, seats asking, or one
 * seat holding the floor beside its owner. Only an auto-granted kind queues
 * behind a holder (DEC-505). It lives inside one open segment; closing the
 * segment returns it to `none`.
 */
export const interjectionStateSchema = z.discriminatedUnion('phase', [
  z.strictObject({ phase: z.literal('none') }),
  z.strictObject({
    phase: z.literal('requested'),
    requests: z
      .array(requestSchema)
      .min(1)
      .readonly()
      .refine(uniqueSeats, 'A seat asks once at a time'),
  }),
  z
    .strictObject({
      phase: z.literal('speaking'),
      holder_participant_id: idSchema,
      kind: interjectionKindSchema,
      granted_at: z.iso.datetime(),
      queue: z
        .array(requestSchema)
        .readonly()
        .refine(uniqueSeats, 'A seat queues once at a time'),
    })
    .refine(
      (state) =>
        !state.queue.some(
          (one) => one.participant_id === state.holder_participant_id,
        ),
      'The holder does not queue behind themselves',
    ),
]);
export type InterjectionState = z.infer<typeof interjectionStateSchema>;
export type InterjectionRequest = z.infer<typeof requestSchema>;

/** A seat that may not ask for this kind again until `until` (INTJ-8). */
export const requestCooldownsSchema = z
  .array(
    z.strictObject({
      participant_id: idSchema,
      kind: interjectionKindSchema,
      until: z.iso.datetime(),
    }),
  )
  .readonly()
  .refine(
    (cooldowns) =>
      new Set(cooldowns.map((one) => `${one.participant_id}:${one.kind}`))
        .size === cooldowns.length,
    'A seat waits once per kind',
  );
export type RequestCooldown = z.infer<typeof requestCooldownsSchema>[number];

/**
 * When the speaking interjection gives the floor back by itself: its grant
 * plus its kind's maximum. Null when none speaks, or when its kind has no
 * policy. The engine's clock, the media reconcile and the browser all read
 * this one instant.
 */
export const interjectionEndsAtMs = (
  state: InterjectionState,
  policies: readonly InterjectionPolicy[],
): number | null => {
  if (state.phase !== 'speaking') return null;
  const policy = policies.find((one) => one.kind === state.kind);
  return policy === undefined
    ? null
    : instantMs(state.granted_at) + policy.maxDurationMs;
};

/** The policy the rules freeze for a kind, or null when the Round takes none of it. */
export const policyOfKind = (
  policies: readonly InterjectionPolicy[],
  kind: InterjectionKind,
): InterjectionPolicy | null =>
  policies.find((policy) => policy.kind === kind) ?? null;

/**
 * A format's offer of a kind at Daisy's defaults (DEC-504): its default
 * structure, a point asked from the other bench where the format has
 * benches, and every timing free within Daisy's bounds.
 */
export const defaultOfferOf = (
  kind: InterjectionKind,
  format: {
    readonly sides: readonly {
      readonly key: SideKey;
      readonly bench?: string | undefined;
    }[];
  },
): InterjectionOffer => {
  const defaults = interjectionDefaults[kind];
  const benched = format.sides.some((side) => side.bench !== undefined);
  return interjectionOfferOf({
    kind,
    from: kind === 'poi' && benched ? 'other-bench' : defaults.from,
    in: defaults.in,
    except: defaults.except,
    grant: defaults.grant,
    clock: defaults.clock,
  });
};
