import { admitsPrincipalAccess } from '@daisy/auth/authorization';
import {
  dispatchMediaMutation,
  dispatchMediaMutations,
  mediaMutationOutcome,
} from './vendor-dispatch';
import type {
  Claim,
  Intent,
  Store,
  MediaOperationInput,
} from './operation-context';
export function createMediaMutations(
  input: MediaOperationInput,
  buildProjection: Parameters<Store['readMediaSession']>[0]['buildProjection'],
) {
  /**
   * A reconcile pass that met a retryable failure (ISSUE-803): it is logged
   * and its raw error goes to the tracker; the session and room are untouched.
   */
  const deferred = (error: unknown) => {
    const requestId = input.nextId();
    input.logger.log(
      'round.media.reconcile_deferred',
      {
        operation: 'round.media.reconcile',
        errorCode: 'INFRASTRUCTURE',
        requestId,
      },
      'Media reconcile deferred; the room is kept',
    );
    input.reporter.capture(error, {
      requestId,
      route: '/api/rounds/:id/media/reconcile',
      errorCode: 'INFRASTRUCTURE',
    });
  };
  const send = (claim: Claim, intent: Intent) => {
    switch (intent.kind) {
      case 'create':
        return input.media.createRoom(claim.roomName);
      case 'delete':
        return input.media.deleteRoom(claim.roomName);
      case 'permissions':
        return input.media.permissions(
          claim.roomName,
          intent.identity,
          intent.payload,
        );
    }
  };
  const markUnsafe = async (claim: Claim, requestId: string) => {
    await input.store.markMediaUnsafe(claim.fence);
    input.logger.log(
      'round.media.unsafe',
      {
        operation: 'round.media.reconcile',
        errorCode: 'INFRASTRUCTURE',
        requestId,
      },
      'Media recovery is unresolved',
    );
  };
  /**
   * Several writes as one batch (FAST-4): journaled and authorized under one
   * Round lock, sent to LiveKit together, settled in one transaction.
   */
  const mutateAll = async (
    claim: Claim,
    intents: readonly Intent[],
    authorize: Parameters<Store['beginMediaMutations']>[0]['authorize'],
  ) => {
    if (intents.length === 0) return { acknowledged: true };
    const requestId = input.nextId();
    return dispatchMediaMutations({
      persist: () =>
        input.store.beginMediaMutations({
          ...claim.fence,
          intents,
          buildProjection,
          admits: admitsPrincipalAccess,
          authorize,
        }),
      dispatch: (index) => send(claim, intents[index]!),
      outcome: (index, error) =>
        mediaMutationOutcome(intents[index]!.kind, error),
      settle: (outcomes) => input.store.settleMediaMutations(outcomes),
      unsafe: () => markUnsafe(claim, requestId),
      deadline: input.deadline,
      reporter: input.reporter,
      requestId,
    });
  };
  const mutate = async (
    claim: Claim,
    intent: Intent,
    authorize: Parameters<Store['beginMediaMutation']>[0]['authorize'],
  ) => {
    const requestId = input.nextId();
    return dispatchMediaMutation({
      persist: () =>
        input.store.beginMediaMutation({
          ...claim.fence,
          intent,
          buildProjection,
          admits: admitsPrincipalAccess,
          authorize,
        }),
      dispatch: () => send(claim, intent),
      outcome: (error) => mediaMutationOutcome(intent.kind, error),
      settle: (id, outcome) => input.store.settleMediaMutation(id, outcome),
      unsafe: () => markUnsafe(claim, requestId),
      deadline: input.deadline,
      reporter: input.reporter,
      requestId,
    });
  };

  return { deferred, mutate, mutateAll };
}
