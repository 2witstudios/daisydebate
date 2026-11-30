import type { DecisionReleasePolicy } from '@daisy/protocol/round-decision-release';
import { createAppError } from '@daisy/errors';
import { createRoundJudgingJobs } from './round-judging-jobs';
import { createBotPublicationOperations } from './bot-publication';
import type { BoundedTransaction } from './bounded-transaction';

export type JudgingOptions = Omit<
  Parameters<typeof createRoundJudgingJobs>[0],
  'run' | 'nextId' | 'decisionRelease'
>;
export type BotPublicationOptions = Omit<
  Parameters<typeof createBotPublicationOperations>[0],
  'run' | 'nextId'
>;
type Jobs = ReturnType<typeof createRoundJudgingJobs>;
type Workers = ReturnType<typeof createBotPublicationOperations>;
function configured<T>(value: T | undefined): T {
  if (value === undefined)
    throw createAppError(
      'INFRASTRUCTURE',
      'Round worker policy is not configured',
    );
  return value;
}

/** The durable workers share the root's actual writer/watchdog admission counter. */
export function roundWorkerEntrypoints(input: {
  readonly run: BoundedTransaction;
  readonly decisionRelease?: DecisionReleasePolicy | undefined;
  readonly nextId: () => string;
  readonly judging: JudgingOptions | undefined;
  readonly botPublication: BotPublicationOptions | undefined;
}) {
  const jobs = input.judging
    ? createRoundJudgingJobs({
        run: input.run,
        nextId: input.nextId,
        ...input.judging,
        decisionRelease: input.decisionRelease,
      })
    : undefined;
  const workers = input.botPublication
    ? createBotPublicationOperations({
        run: input.run,
        nextId: input.nextId,
        ...input.botPublication,
      })
    : undefined;
  return {
    scanRoundJudgingJobs: (...args: Parameters<Jobs['scan']>) =>
      jobs ? jobs.scan(...args) : Promise.resolve([]),
    claimRoundJudgingJob: (...args: Parameters<Jobs['claim']>) =>
      configured(jobs).claim(...args),
    verifyRoundJudgingJob: (...args: Parameters<Jobs['verify']>) =>
      configured(jobs).verify(...args),
    recordRoundJudgingAttemptFailure: (
      ...args: Parameters<Jobs['recordAttemptFailure']>
    ) => configured(jobs).recordAttemptFailure(...args),
    renewRoundJudgingJob: (...args: Parameters<Jobs['renew']>) =>
      configured(jobs).renew(...args),
    beginRoundJudgingModelCall: (...args: Parameters<Jobs['beginModelCall']>) =>
      configured(jobs).beginModelCall(...args),
    recordRoundJudgingUsage: (...args: Parameters<Jobs['recordUsage']>) =>
      configured(jobs).recordUsage(...args),
    saveRoundJudgingResult: (...args: Parameters<Jobs['saveResult']>) =>
      configured(jobs).saveResult(...args),
    saveRoundJudgingStage: (...args: Parameters<Jobs['saveStage']>) =>
      configured(jobs).saveStage(...args),
    submitRoundJudgingResult: (...args: Parameters<Jobs['submitResult']>) =>
      configured(jobs).submitResult(...args),
    beginRoundBotGeneration: (
      ...args: Parameters<Workers['beginGeneration']>
    ) => configured(workers).beginGeneration(...args),
    finishRoundBotGeneration: (
      ...args: Parameters<Workers['finishGeneration']>
    ) => configured(workers).finishGeneration(...args),
    scanRoundBotWorkers: (limit: number) =>
      workers ? workers.scanWorkers(limit) : Promise.resolve([]),
    claimRoundBotWorker: (...args: Parameters<Workers['claimWorker']>) =>
      configured(workers).claimWorker(...args),
    verifyRoundBotWorker: (...args: Parameters<Workers['verifyBotWorker']>) =>
      configured(workers).verifyBotWorker(...args),
    renewRoundBotWorker: (...args: Parameters<Workers['renewWorker']>) =>
      configured(workers).renewWorker(...args),
    revokeRoundBotWorker: (...args: Parameters<Workers['revoke']>) =>
      configured(workers).revoke(...args),
    verifyRoundBotPublication: (
      ...args: Parameters<Workers['verifyBotPublication']>
    ) => configured(workers).verifyBotPublication(...args),
    verifyRoundBotPoint: (...args: Parameters<Workers['verifyBotPoint']>) =>
      configured(workers).verifyBotPoint(...args),
    beginRoundBotPhrase: (...args: Parameters<Workers['beginBotPhrase']>) =>
      configured(workers).beginBotPhrase(...args),
    endRoundBotPhrase: (...args: Parameters<Workers['endBotPhrase']>) =>
      configured(workers).endBotPhrase(...args),
    revealRoundBotPhrase: (...args: Parameters<Workers['revealBotPhrase']>) =>
      configured(workers).revealBotPhrase(...args),
    readRoundBotPeerLine: (...args: Parameters<Workers['readPeerLine']>) =>
      configured(workers).readPeerLine(...args),
    readRoundBotFloor: (...args: Parameters<Workers['readFloor']>) =>
      configured(workers).readFloor(...args),
    watchRoundBotFloor: (...args: Parameters<Workers['watchBotFloor']>) =>
      configured(workers).watchBotFloor(...args),
  };
}
