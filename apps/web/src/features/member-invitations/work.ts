import type { ProcessFeature } from '../../server/process-work';
import { memberInvitationRetentionTarget } from './retention';

/** This feature in the web process: its retention target. */
export const memberInvitationsInProcess: ProcessFeature = {
  retention: ({ app }) => [memberInvitationRetentionTarget(app.database)],
};
