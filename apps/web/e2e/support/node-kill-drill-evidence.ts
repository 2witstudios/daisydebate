import { z } from 'zod';
import { executeLaunchEvidence } from './launch-evidence-worker';

const instant = z.iso.datetime();
const evidenceSchema = z.object({
  status: z.string(),
  observedAt: instant,
  sessions: z.array(
    z.object({
      unsafeAt: instant.nullable(),
      lastPassClean: z.boolean(),
      endedAt: instant.nullable(),
    }),
  ),
  segments: z.array(
    z.object({
      id: z.string(),
      startedAt: instant,
      endedAt: instant.nullable(),
      durationMs: z.number(),
    }),
  ),
  grants: z.array(
    z.object({
      segmentId: z.string(),
      participantId: z.string(),
      startedAt: instant,
      endedAt: instant.nullable(),
    }),
  ),
  observations: z.array(
    z.object({
      segmentId: z.string(),
      participantId: z.string(),
      from: instant,
      until: instant,
    }),
  ),
  adjudications: z.array(z.object({ decision: z.string() })),
  /** Each span no capture worker held the Round's media session (ADR 0973). */
  captureLapses: z.array(z.object({ from: instant, to: instant })),
  /** The highest capture lease epoch of the Round's sessions; 0 before any claim. */
  captureEpoch: z.number().int().nonnegative(),
  incidents: z.number().nullable(),
  /** Each incident's cause, oldest first. */
  causes: z.array(z.string()),
  resumePoints: z.array(z.string()),
  returnedMs: z.number(),
});
export type DrillEvidence = z.infer<typeof evidenceSchema>;

export const drillEvidence = async (roundId: string) =>
  evidenceSchema.parse(
    JSON.parse(
      await executeLaunchEvidence(
        'node-kill-drill-evidence-process.ts',
        roundId,
      ),
    ),
  );
