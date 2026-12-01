import { resolveRoomConfiguration } from '@daisy/debate-engine';
import type {
  InterjectionKind,
  InterjectionOffer,
  InterjectionSetting,
} from '@daisy/protocol/interjection';
import {
  roomCommandSchema,
  type RoomCommand,
  type RoomView,
} from '@daisy/protocol/room-contract';
import { roomConfigSchema } from '@daisy/protocol/room';

import { readDuration } from './duration-input';
import { drawFieldNames, drawSettings } from './prepare-draw-settings';
import { yieldChoices } from './yield-choice';

type Prepared =
  | { readonly kind: 'prepared'; readonly command: RoomCommand }
  | { readonly kind: 'conflict' | 'invalid' | 'forbidden' };
const durationFields = (name: string) => [`duration.${name}`];

function allowedFields(view: RoomView) {
  const capability = view.definition.configurable;
  return new Set([
    'expectedVersion',
    'commandId',
    ...durationFields('countdown'),
    ...view.definition.segments.flatMap((segment) =>
      durationFields(`segment.${segment.key}`),
    ),
    ...(capability.preRoundPrep
      ? ['preRoundPrep', ...durationFields('preRound')]
      : []),
    ...(capability.inRoundPrep
      ? ['inRoundPrep', ...durationFields('budget')]
      : []),
    ...capability.interaction.interjections.flatMap((offer) => [
      interjectionField(offer.kind),
      ...interjectionTimings(offer).flatMap((timing) =>
        durationFields(interjectionField(offer.kind, timing)),
      ),
    ]),
    ...(capability.interaction.yield ? ['yield'] : []),
    ...(capability.resolutionDraw ? drawFieldNames : []),
  ]);
}
/** The timings a Room may choose for an offered kind: those whose bound is a range. */
export type InterjectionTiming =
  | 'maxDurationMs'
  | 'protectedStartMs'
  | 'protectedEndMs'
  | 'requestLapseMs'
  | 'requestCooldownMs';
export const interjectionTimings = (
  offer: InterjectionOffer,
): readonly InterjectionTiming[] =>
  (
    [
      'maxDurationMs',
      'protectedStartMs',
      'protectedEndMs',
      'requestLapseMs',
      'requestCooldownMs',
    ] as const
  ).filter((timing) => {
    const bound = offer[timing];
    return bound !== null && bound.max > bound.min;
  });

/** A kind's form field, or one of its timings': `interjection.poi.maxDurationMs`. */
export const interjectionField = (
  kind: InterjectionKind,
  timing?: InterjectionTiming,
): string =>
  timing === undefined
    ? `interjection.${kind}`
    : `interjection.${kind}.${timing}`;

function configFields(view: RoomView, form: FormData) {
  const capability = view.definition.configurable;
  return {
    preRoundPrep:
      form.get('preRoundPrep') === 'on'
        ? { enabled: true, durationMs: readDuration(form, 'preRound') }
        : { enabled: false },
    resolutionDraw: drawSettings(view, form).resolutionDraw,
    inRoundPrep:
      form.get('inRoundPrep') === 'on'
        ? { enabled: true, budgetMsPerSide: readDuration(form, 'budget') }
        : { enabled: false },
    speechTiming: {
      countdownMs: readDuration(form, 'countdown'),
      segmentDurationOverrides: Object.fromEntries(
        view.definition.segments.map((segment) => [
          segment.key,
          readDuration(form, `segment.${segment.key}`),
        ]),
      ),
    },
    interjections: capability.interaction.interjections.map(
      (offer): InterjectionSetting => {
        if (form.get(interjectionField(offer.kind)) !== 'on')
          return { kind: offer.kind, enabled: false };
        // A timing the form does not offer is the offer's only value.
        const timed = (timing: InterjectionTiming) =>
          interjectionTimings(offer).includes(timing)
            ? readDuration(form, interjectionField(offer.kind, timing))
            : (offer[timing]?.min ?? 0);
        return {
          kind: offer.kind,
          enabled: true,
          maxDurationMs: timed('maxDurationMs'),
          protectedStartMs: timed('protectedStartMs'),
          protectedEndMs: timed('protectedEndMs'),
          requestLapseMs:
            offer.requestLapseMs === null ? null : timed('requestLapseMs'),
          requestCooldownMs: timed('requestCooldownMs'),
        };
      },
    ),
    yielding: capability.interaction.yield
      ? (yieldChoices(capability.interaction.yield, view.config.yielding).find(
          ([choice]) => choice === form.get('yield'),
        )?.[1] ?? {})
      : null,
  };
}

function fieldsAreValid(view: RoomView, form: FormData) {
  const allowed = allowedFields(view);
  return [...form].every(
    ([key, value]) =>
      key.startsWith('$ACTION_') ||
      (allowed.has(key) &&
        typeof value === 'string' &&
        form.getAll(key).length === 1),
  );
}

/** Consumer conversion only; CAP rechecks host/version/legal rules atomically. */
export function prepareSettings(view: RoomView, form: FormData): Prepared {
  if (!view.capabilities.canEdit) return { kind: 'forbidden' };
  if (!fieldsAreValid(view, form)) return { kind: 'invalid' };
  if (Number(form.get('expectedVersion')) !== view.version)
    return { kind: 'conflict' };
  const config = roomConfigSchema.safeParse(configFields(view, form));
  if (
    !config.success ||
    !resolveRoomConfiguration(view.definition, config.data).ok
  )
    return { kind: 'invalid' };
  const { topic } = drawSettings(view, form);
  const command = roomCommandSchema.safeParse({
    type: 'update-config',
    expectedVersion: Number(form.get('expectedVersion')),
    commandId: form.get('commandId'),
    config: config.data,
    ...(topic === undefined ? {} : { topic }),
  });
  return command.success
    ? { kind: 'prepared', command: command.data }
    : { kind: 'invalid' };
}
