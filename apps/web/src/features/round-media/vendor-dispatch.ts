import { isAppError } from '@daisy/errors';
import type { ErrorReporter } from '@daisy/observability';

export type MediaMutationOutcome = 'succeeded' | 'failed' | 'unknown';
/**
 * What a provider error proves (ISSUE-464): not found on a delete proves the
 * room is absent, so the deletion holds; any other definite refusal failed;
 * anything else, a network failure, timeout or provider fault, stays unknown.
 */
export function mediaMutationOutcome(
  kind: 'create' | 'delete' | 'permissions',
  error: unknown,
): MediaMutationOutcome {
  if (!isAppError(error)) return 'unknown';
  if (error.code === 'NOT_FOUND' && kind === 'delete') return 'succeeded';
  return error.code === 'NOT_FOUND' || error.code === 'CONFLICT'
    ? 'failed'
    : 'unknown';
}

type Settled = {
  readonly id: string;
  readonly outcome: Exclude<MediaMutationOutcome, 'unknown'>;
};
type Answer =
  | { readonly kind: 'answered'; readonly settled: Settled }
  | { readonly kind: 'unknown'; readonly error: unknown };

/**
 * A batch of journaled vendor writes (FAST-4): every write is sent at once,
 * each waited on under its own deadline, and the answered ones settle in one
 * transaction. A deadline bounds waiting, never the provider's work: a write
 * still unanswered stays pending, the session is marked unsafe, and a late
 * answer settles it on its own.
 */
export async function dispatchMediaMutations(input: {
  readonly persist: () => Promise<readonly string[]>;
  readonly dispatch: (index: number) => Promise<unknown>;
  /** Classifies a provider error; only `unknown` leaves the mutation pending. */
  readonly outcome: (index: number, error: unknown) => MediaMutationOutcome;
  readonly settle: (outcomes: readonly Settled[]) => Promise<void>;
  readonly unsafe: () => Promise<void>;
  readonly deadline: <T>(work: Promise<T>) => Promise<T>;
  readonly reporter: ErrorReporter;
  readonly requestId: string;
}): Promise<{ readonly acknowledged: boolean }> {
  const ids = await input.persist();
  const replies = ids.map((id, index) =>
    Promise.resolve()
      .then(() => input.dispatch(index))
      .then(
        () => ({ id, outcome: 'succeeded' as const }),
        (error: unknown) => {
          const outcome = input.outcome(index, error);
          if (outcome === 'unknown') throw error;
          return { id, outcome };
        },
      ),
  );
  const answers = await Promise.all(
    replies.map((reply) =>
      input.deadline(reply).then(
        (settled): Answer => ({ kind: 'answered', settled }),
        (error: unknown): Answer => ({ kind: 'unknown', error }),
      ),
    ),
  );
  const settled = answers.flatMap((answer) =>
    answer.kind === 'answered' ? [answer.settled] : [],
  );
  let fault = answers.find((answer) => answer.kind === 'unknown');
  try {
    await input.deadline(input.settle(settled));
  } catch (error) {
    fault ??= { kind: 'unknown', error };
  }
  answers.forEach((answer, index) => {
    // Only a provider answer resolves a write; a late one settles by itself.
    if (answer.kind === 'unknown')
      void replies[index]!.then((late) => input.settle([late])).catch(
        () => undefined,
      );
  });
  if (fault?.kind === 'unknown') {
    try {
      await input.unsafe();
    } finally {
      input.reporter.capture(fault.error, {
        requestId: input.requestId,
        route: '/api/rounds/:id/media/reconcile',
        errorCode: 'INFRASTRUCTURE',
      });
    }
    return { acknowledged: false };
  }
  return {
    acknowledged: settled.every(({ outcome }) => outcome === 'succeeded'),
  };
}

/** One journaled vendor write: a batch of one. */
export function dispatchMediaMutation(input: {
  readonly persist: () => Promise<string>;
  readonly dispatch: () => Promise<unknown>;
  /** Classifies a provider error; only `unknown` leaves the mutation pending. */
  readonly outcome: (error: unknown) => MediaMutationOutcome;
  readonly settle: (
    id: string,
    outcome: Exclude<MediaMutationOutcome, 'unknown'>,
  ) => Promise<void>;
  readonly unsafe: () => Promise<void>;
  readonly deadline: <T>(work: Promise<T>) => Promise<T>;
  readonly reporter: ErrorReporter;
  readonly requestId: string;
}): Promise<{ readonly acknowledged: boolean }> {
  return dispatchMediaMutations({
    ...input,
    persist: async () => [await input.persist()],
    dispatch: () => input.dispatch(),
    outcome: (_index, error) => input.outcome(error),
    settle: async (outcomes) => {
      for (const { id, outcome } of outcomes) await input.settle(id, outcome);
    },
  });
}
