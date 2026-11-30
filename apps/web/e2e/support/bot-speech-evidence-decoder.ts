import { z } from 'zod';
import { seatRefSchema, seatKindSchema } from '@daisy/protocol/seats';

const count = z.int().nonnegative();
/** The seat columns a row carries, read back as the one seat they name. */
const seatColumns = {
  seatKind: seatKindSchema,
  side: z.string().nullable(),
  slot: count,
};
const toSeat = <T extends z.infer<z.ZodObject<typeof seatColumns>>>({
  seatKind,
  side,
  slot,
  ...rest
}: T) => ({
  ...rest,
  seat: seatRefSchema.parse(
    seatKind === 'side'
      ? { kind: seatKind, side, slot }
      : { kind: seatKind, slot },
  ),
});
const evidence = z.strictObject({
  runs: z.array(
    z
      .strictObject({
        ...seatColumns,
        kind: z.string().min(1),
        /** The model the run asked for, as recorded. */
        model: z.string().nullable(),
        /** The rules key of the segment the run spoke in; judging has none. */
        segment: z.string().nullable(),
        outcome: z.string().nullable(),
        requests: count,
        inputTokens: count,
        outputTokens: count,
        characters: count,
      })
      .transform(toSeat),
  ),
  /** Each bot's authored lines in played order: lengths and states only. */
  lines: z.array(
    z
      .strictObject({
        ...seatColumns,
        characters: count,
        complete: z.boolean(),
        interrupted: z.boolean(),
      })
      .transform(toSeat),
  ),
  /**
   * Where each seat's capture began in each speech, from the speech's start:
   * its first transcript observation, as `media.capture.sealed` reports it
   * (`captureStartMs`). A seat appears once its capture is live (ISSUE-1566).
   */
  captures: z.array(
    z
      .strictObject({
        ...seatColumns,
        segment: z.string().min(1),
        captureStartMs: count,
      })
      .transform(toSeat),
  ),
  /**
   * The seats the capture worker reports it hears now: live during a speech,
   * before any observation of it is written (ISSUE-1566).
   */
  heard: z.array(z.strictObject(seatColumns).transform(toSeat)),
  /** Each bot seat's interjection commands, in the order applied (ADR 0950). */
  presses: z.array(
    z
      .strictObject({
        ...seatColumns,
        segment: z.string().min(1),
        type: z.string().min(1),
      })
      .transform(toSeat),
  ),
});
/** Exact local portable boundary; malformed worker output never becomes evidence. */
export function decodeBotSpeechEvidence(stdout: string) {
  try {
    return evidence.parse(JSON.parse(stdout));
  } catch {
    throw new Error('Invalid bot speech evidence payload');
  }
}
