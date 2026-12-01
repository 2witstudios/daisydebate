import { sha3Hex } from '@daisy/digest';

/**
 * When a bot opponent offers a point (BOTI-4): two instants inside the
 * speaker's window W, from its protected start to its protected end, at
 * W.start + |W|·(0.20 + 0.20·u₁) and W.start + |W|·(0.60 + 0.20·u₂). Each u
 * is the first 32 bits of SHA3-256 over the Round, the segment and the
 * seat, over 2³². They replay exactly from the stored Round, yet differ
 * from Round to Round, so a speaker cannot learn them from play; they are
 * not secret, since the ids are in the Round view (DEC-545).
 */
export const offerInstants = (
  seat: {
    readonly roundId: string;
    readonly sequence: number;
    readonly participantId: string;
  },
  window: { readonly opensAtMs: number; readonly closesAtMs: number },
): readonly [number, number] => {
  const spanMs = Math.max(0, window.closesAtMs - window.opensAtMs);
  const at = (i: 1 | 2, from: number) =>
    Math.round(window.opensAtMs + spanMs * (from + 0.2 * seatDraw(seat, i)));
  return [at(1, 0.2), at(2, 0.6)];
};

/** The seat's draw for instant `i`, in [0, 1). */
const seatDraw = (
  seat: {
    readonly roundId: string;
    readonly sequence: number;
    readonly participantId: string;
  },
  i: number,
): number =>
  Number.parseInt(
    sha3Hex(
      `${seat.roundId}:${seat.sequence}:${seat.participantId}:${i}`,
    ).slice(0, 8),
    16,
  ) /
  2 ** 32;
