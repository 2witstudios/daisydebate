import type { Waits } from '@daisy/clock';
import type { ErrorReporter } from '@daisy/observability';
import { startMailQueueWorker } from '../mail/queue-worker';
import { MAIL_QUEUE_BATCH } from '../mail/retry-policy';
import { createNotificationEmailDelivery } from './email/delivery';
import { trialOfferStands } from './email/trial-offer';
import { canReadTournamentInbox } from './read-notifications';
import { createUnreadMessagesEmailDelivery } from '../messaging/unread-email';
import type { EmailMessage } from '../mail/types';
import { deriveUnsubscribeSubkey } from './email/unsubscribe-token';
import type { App } from '../../server/app';
import { workerFailures } from '../../server/recoverable-failure';
import { nextWorkerToken } from '../../server/worker-token';

/**
 * The away-mail worker (ADR 0144, LAUNCH-11): one email per emailed
 * notification and Messaging's unread-messages email, under one daily
 * ceiling across both. Every web instance runs it, and the job leases keep
 * instances off each other's mail.
 */
export function startNotificationMail(input: {
  readonly app: App;
  readonly waits: Waits;
  readonly reporter?: ErrorReporter;
}) {
  const { app } = input;
  const failed = workerFailures(app, input.reporter)(
    'notification.mail.failed',
    'notification.mail',
    'Notification email stays queued',
  );
  // A live connection in any tab means the member sees it in Daisy.
  // Presence down reads as away: a late email beats a lost one.
  const isOnline = async (actorId: string) => {
    try {
      const { connections, nowMs } =
        await app.redis.readActorConnections(actorId);
      return connections.some((connection) => connection.expiresAtMs > nowMs);
    } catch {
      return false;
    }
  };
  const shared = {
    store: app.database,
    deliver: (message: EmailMessage) =>
      app.deliverMail('notification')(message),
    isOnline,
    appUrl: app.config.PUBLIC_APP_URL,
    unsubscribeSubkey: deriveUnsubscribeSubkey(
      app.mailConfig().RECIPIENT_HASH_SECRET,
    ),
    nextToken: nextWorkerToken,
    now: () => app.clock.now(),
    failed: (error: unknown) => failed(error, 'decide'),
    // The daily ceiling counts both queues' sends and holds: each publishes
    // its own count.
    spentSince: async (spent: {
      readonly userId: string;
      readonly since: string;
      readonly except: readonly string[];
    }) => {
      const notifications =
        await app.database.countNotificationEmailsSpent(spent);
      const messages =
        await app.database.countMessagingUnreadEmailsSpent(spent);
      return {
        sent: notifications.sent + messages.sent,
        held: notifications.held + messages.held,
      };
    },
  };
  return startMailQueueWorker({
    // Notification emails, then Messaging's unread-messages email, on one tick.
    run: async (limit) =>
      (await createNotificationEmailDelivery({
        ...shared,
        access: { canReadTournament: canReadTournamentInbox },
        offerStands: trialOfferStands(app),
      }).run(limit)) +
      (await createUnreadMessagesEmailDelivery(shared).run(limit)),
    batch: MAIL_QUEUE_BATCH,
    everyMs: 5_000,
    waits: input.waits,
    failed: (error) => failed(error, 'send'),
  });
}
