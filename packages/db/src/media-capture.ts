import {
  readCaptureEvidencePayload,
  loadCaptureEvidencePayload,
} from './necessary-evidence-read';
import { adoptCaptureEvidencePayload } from './necessary-evidence-payload';
import {
  reserveCaptureEvidenceIntent,
  evidencePolicyOf,
} from './capture-evidence-intents';
import { withdrawRoundEvidence } from './necessary-evidence-rounds';
import { claimEvidenceAcquisition } from './necessary-evidence-reconciliation';
import { createAppError } from '@daisy/errors';
import { eq, sql } from 'drizzle-orm';
import {
  captureAdmission,
  lockCaptureRound,
  validCaptureIds,
  type CaptureDependencies,
} from './media-capture-context';
import { mediaWorkerLeases } from './schema/transcript-segments';
import { readMediaCaptureState } from './media-capture-read';
import {
  captureLeaseRefusals,
  mediaWorkerLeaseEpoch,
  verifyMediaWorkerLease,
} from './media-worker-lease';
import { appendCapturedTranscript } from './captured-transcript';
import { recordCaptureLapse } from './capture-lapses';
import { observeCapturedStream, sealCapturedStream } from './capture-stream';
import { run as runStatement, query } from './raw-rows';
import { z } from 'zod';
import { commandDigest } from '@daisy/digest';
import { idSchema } from '@daisy/protocol/primitives';

/** Internal composition: inject the existing pool's actual bounded transaction. */
export const mediaCaptureOperations = (dependencies: CaptureDependencies) => ({
  readMediaCaptureState(raw: unknown) {
    const input = parseCapture(captureReadSchema, raw);
    return dependencies.run((tx) =>
      readMediaCaptureState(tx, input, dependencies),
    );
  },
  /**
   * The one capture lease-validity predicate for capture's heard report: this worker's
   * epoch, an unexpired lease, a session not ended, unsafe or being deleted,
   * and its segment still open. Read without the Round lock; returns fresh
   * PostgreSQL time.
   */
  readCurrentCaptureLease(raw: unknown) {
    const input = parseCapture(captureLeaseCheckSchema, raw);
    return dependencies.run(async (tx) => {
      const [row] = await query(
        tx,
        z.object({ serverNow: z.string() }),
        sql`
        select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "serverNow"
        from media_worker_leases l
        join media_sessions s on s.id=l.session_id
        where l.session_id=${input.sessionId} and s.round_id=${input.roundId}
          and l.worker_id=${input.workerId} and l.epoch=${input.epoch}
          and l.expires_at>clock_timestamp()
          and s.ended_at is null and s.unsafe_at is null
          and s.deletion_requested_at is null
          and (${input.segmentId}::text is null or exists(
            select 1 from round_segments g
            where g.round_id=s.round_id and g.id=${input.segmentId} and g.ended_at is null))`,
      );
      if (!row)
        throw createAppError('CONFLICT', 'Capture worker lease is stale');
      return row;
    });
  },
  verifyMediaWorkerLease(raw: unknown, purpose: 'recover' | 'mint') {
    if (!['recover', 'mint'].includes(purpose))
      throw createAppError('VALIDATION');
    const input = parseCapture(captureWorkerIdentitySchema, raw);
    return dependencies.run((tx) =>
      verifyMediaWorkerLease(tx, input, dependencies, purpose),
    );
  },
  async claimMediaWorkerLease(raw: unknown) {
    const input = parseCapture(captureLeaseSchema, raw);
    return dependencies.run(async (tx) => {
      const tick = await lockCaptureRound(tx, input, dependencies);
      validCaptureIds(input.workerId);
      const [current] = await tx
        .select()
        .from(mediaWorkerLeases)
        .where(eq(mediaWorkerLeases.sessionId, input.sessionId))
        .for('update');
      const now = await captureAdmission(
        tx,
        input.roundId,
        tick.transcriptAdmissionCutoff,
        dependencies,
      );
      const epoch = mediaWorkerLeaseEpoch(
        current,
        input,
        now,
        captureLeaseRefusals,
      );
      const expiresAt = new Date(now.getTime() + input.leaseMs);
      await tx
        .insert(mediaWorkerLeases)
        .values({
          sessionId: input.sessionId,
          workerId: input.workerId,
          epoch,
          expiresAt,
          renewedAt: now,
        })
        .onConflictDoUpdate({
          target: mediaWorkerLeases.sessionId,
          set: { workerId: input.workerId, epoch, expiresAt, renewedAt: now },
        });
      // No worker held the session until this claim: that span is the platform's (ADR 0973).
      // A reinstatement keeps its epoch: that worker rode through holding its frames
      // (ADR 0094), so its own coverage, never its lease, says what it heard.
      if (!current || (current.expiresAt <= now && epoch !== current.epoch))
        await recordCaptureLapse(tx, {
          sessionId: input.sessionId,
          lastHeldAt: current?.renewedAt ?? null,
          now,
        });
      // A renewal past expiry is a ride-through ending: its length is the measure.
      const expiredForMs =
        current && input.expectedEpoch !== undefined
          ? now.getTime() - current.expiresAt.getTime()
          : 0;
      return {
        epoch,
        expiresAt: expiresAt.toISOString(),
        ...(expiredForMs > 0 ? { reinstatedAfterMs: expiredForMs } : {}),
      };
    });
  },
  /**
   * Ends this exact epoch's lease now, so a successor need not wait out its
   * expiry. A worker releasing a live lease held the session until now, so a
   * successor's capture lapse starts here (ADR 0973); an expired lease keeps
   * its last renewal, never its run-out. Any other epoch or worker is left alone. The row stays: the next
   * claim still moves the epoch on.
   */
  releaseMediaWorkerLease(raw: unknown) {
    const input = parseCapture(captureWorkerIdentitySchema, raw);
    return dependencies.run(async (tx) => {
      await runStatement(
        tx,
        sql`
        update media_worker_leases set expires_at=least(expires_at,clock_timestamp()),
          renewed_at=greatest(renewed_at,case when expires_at>clock_timestamp() then clock_timestamp() end)
        where session_id=${input.sessionId} and worker_id=${input.workerId}
          and epoch=${input.epoch}
          and session_id in (select id from media_sessions where round_id=${input.roundId})`,
      );
      return null;
    });
  },
  /** Internal privacy/service operation, not mounted in the signed capture handler. */
  withdrawCaptureEvidence(raw: unknown) {
    evidencePolicyOf(dependencies);
    const input = parseCapture(captureRoundEvidenceSchema, raw);
    return dependencies.run((tx) => withdrawRoundEvidence(tx, input.roundId));
  },
  claimCaptureEvidenceReconciliation(raw: unknown) {
    const input = parseCapture(captureEvidenceReconciliationSchema, raw);
    return dependencies.run((tx) =>
      claimEvidenceAcquisition(tx, input, dependencies),
    );
  },
  loadCaptureEvidencePayload(raw: unknown) {
    evidencePolicyOf(dependencies);
    return dependencies.run((tx) => loadCaptureEvidencePayload(tx, raw));
  },
  readCaptureEvidencePayload(raw: unknown) {
    evidencePolicyOf(dependencies);
    return dependencies.run((tx) => readCaptureEvidencePayload(tx, raw));
  },
  adoptCaptureEvidence(raw: unknown) {
    evidencePolicyOf(dependencies);
    return dependencies.run((tx) => adoptCaptureEvidencePayload(tx, raw));
  },
  reserveCaptureEvidence(raw: unknown) {
    const input = parseCapture(captureEvidenceIntentSchema, raw);
    return dependencies.run((tx) =>
      reserveCaptureEvidenceIntent(tx, input, dependencies),
    );
  },
  appendCapturedTranscript(raw: unknown) {
    const input = parseCapture(captureClipSchema, raw);
    return dependencies.run((tx) =>
      appendCapturedTranscript(tx, input, dependencies),
    );
  },
  observeCapturedStream(raw: unknown) {
    const input = parseCapture(captureObservationSchema, raw);
    return dependencies.run((tx) =>
      observeCapturedStream(tx, input, dependencies),
    );
  },
  sealCapturedStream(raw: unknown) {
    const input = parseCapture(captureSealSchema, raw);
    return dependencies.run((tx) =>
      sealCapturedStream(tx, input, dependencies),
    );
  },
});

const leaseFields = {
  roundId: idSchema,
  sessionId: idSchema,
  workerId: idSchema,
};
const streamFields = {
  ...leaseFields,
  epoch: z.number().int().positive().max(2147483647),
  segmentId: idSchema,
  roundParticipantId: idSchema,
};
const captureWorkerIdentitySchema = z
  .object({
    ...leaseFields,
    epoch: z.number().int().positive().max(2147483647),
  })
  .strict();
const captureLeaseCheckSchema = captureWorkerIdentitySchema.safeExtend({
  /** Null during a countdown, when no segment is current to check against. */
  segmentId: idSchema.nullable(),
});
export const captureReadSchema = captureWorkerIdentitySchema
  .safeExtend({
    segmentId: idSchema.optional(),
    expectedVersion: z.number().int().nonnegative().max(2147483647).optional(),
    afterIntervalId: idSchema.optional(),
  })
  .refine(
    (value) =>
      !value.afterIntervalId ||
      (value.expectedVersion !== undefined && value.segmentId !== undefined),
  );
const captureLeaseSchema = z
  .object({
    ...leaseFields,
    leaseMs: z.number().int().min(1000).max(30000),
    expectedEpoch: z.number().int().positive().max(2147483647).optional(),
  })
  .strict();
const trackId = z.string().min(1).max(128);
const iso = z.iso.datetime({ precision: 3 });
export const captureClipSchema = z
  .object({
    ...streamFields,
    trackId,
    startOffsetMs: z.number().int().nonnegative(),
    durationMs: z.number().int().min(1).max(60000),
    text: z
      .string()
      .min(1)
      .max(20000)
      .refine((value) => value.trim().length > 0),
    before: iso,
    after: iso,
  })
  .strict();
const captureEvidenceReconciliationSchema = z.strictObject({
  roundId: idSchema,
  evidenceId: idSchema,
  workerId: idSchema,
});
const captureRoundEvidenceSchema = z.strictObject({ roundId: idSchema });
export const captureEvidenceIntentSchema = captureClipSchema
  .omit({ text: true })
  .safeExtend({
    evidenceId: idSchema,
    authorityId: idSchema,
    bodyDigest: z.string().regex(/^[a-f0-9]{64}$/),
    reservedBytes: z.number().int().min(1).max(65536),
    durationMs: z.number().int().min(1).max(400),
  });
export const captureObservationSchema = z
  .object({ ...streamFields, trackId, observedFrom: iso, observedUntil: iso })
  .strict();
export const captureSealSchema = z
  .object({
    ...streamFields,
    expectedChunkCount: z.number().int().nonnegative(),
    /** The sealing process lost frames or writes it held; never complete. */
    framesLost: z.boolean(),
  })
  .strict();
export function parseCapture<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success)
    throw createAppError('VALIDATION', 'Invalid capture input');
  return result.data;
}
export const captureDigest = (fields: readonly unknown[]) =>
  commandDigest(fields);
