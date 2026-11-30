import { instantMs } from '@daisy/clock';
import type {
  PlatformIncidentCause,
  RuntimeCheckpoint,
} from '@daisy/protocol/round';

/** The words every viewer of a held Round reads, by what failed: seats, judges and spectators alike. */
const HELD: Readonly<Record<PlatformIncidentCause, string>> = {
  vendor_unreachable:
    "Daisy's media server failed. Your time is safe. Resuming when everyone is back.",
  room_retired:
    "Daisy's media server failed. Your time is safe. Resuming when everyone is back.",
  control_unreachable:
    'Daisy lost contact with this Round. The clock stopped, and your time is safe. Resuming once Daisy is back.',
};

/** What a held Round says at one instant; null when nothing holds it. */
export function roundIncidentNotice(
  checkpoint: RuntimeCheckpoint | null,
  nowMs: number,
): { readonly held: string; readonly resumesInSeconds: number | null } | null {
  const incident = checkpoint?.incident;
  if (!incident || incident.phase === 'none') return null;
  const held = HELD[incident.cause];
  if (incident.phase === 'paused') return { held, resumesInSeconds: null };
  const leftMs = instantMs(incident.until) - nowMs;
  return leftMs <= 0
    ? null
    : { held, resumesInSeconds: Math.ceil(leftMs / 1000) };
}
