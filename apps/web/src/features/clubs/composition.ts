import { createBillingStripe } from '../billing/stripe-client';
import { defineComposition } from '../../server/composition';
import { memberHttpBoundary } from '../auth/member-boundary';
import { nowMs } from '@daisy/clock';
import type Stripe from 'stripe';
import { createId } from '@paralleldrive/cuid2';
import {
  authorize,
  canManageBilling,
  canPurchaseClub,
  clubSeatGrants,
  subscriptionAccess,
} from '@daisy/auth/authorization';
import type { App } from '../../server/app';
import type { BudgetedMemberBoundary } from '../auth/member-boundary';
import { releaseAdmission } from '../flags/admission';
import { createRequestFlagReader } from '../flags/reader';
import { releaseFlagDefault } from '../flags/release-default';
import { CommandDenied } from '../tab/commands/run-command';
import { organizationCommand } from '../tab/operations/organization';
import { stripeCheckoutPort } from '../billing/checkout-vendor';
import { stripePortalPort } from '../billing/portal-session';
import { createClubBilling, stripeClubPlanPort } from '../billing/club-billing';
import { createClubSeatCommands } from './invitation-resend';
import { composeClubRoutes, type StartClub } from './routes';
import { decideClubManagerAdmission } from '@daisy/protocol/club-manager-admission';

/**
 * The clubs integration root: billing's Club runtime, Tab's organisation
 * command (a club is a Tab organisation) and the club seat store, each
 * handed to the routes as a named input. Loaded lazily with billing, since
 * it holds the Stripe client.
 */
function composeClubs(
  app: App,
  stripe: Pick<
    Stripe,
    'checkout' | 'billingPortal' | 'subscriptions' | 'invoices'
  > | null,
  boundary: BudgetedMemberBoundary,
) {
  const config = app.config.billing;
  const club =
    config.kind === 'stripe' && config.club !== null
      ? { mode: config.mode, club: config.club }
      : null;
  const releaseDefault = releaseFlagDefault(app.config);
  const flags = createRequestFlagReader({
    read: app.database.readFlagSnapshot,
    now: () => nowMs(app.clock),
    diagnostic: () =>
      app.logger.log(
        'flags.read.failed',
        { operation: 'flags.read', cause: 'unavailable' },
        'Release control read failed',
      ),
    releaseDefault,
  });
  const member = app.database.billingMember({
    manage: canManageBilling,
    purchase: canPurchaseClub,
    granted: () => false,
  });
  const seats = createClubSeatCommands(app.database.clubSeats(clubSeatGrants));
  const returnOrigin = new URL(app.auth().config.PUBLIC_APP_URL).origin;
  const billing = createClubBilling({
    vendor:
      club && stripe
        ? {
            ...club,
            checkout: stripeCheckoutPort(stripe),
            portal: stripePortalPort(stripe),
            plan: stripeClubPlanPort(stripe),
          }
        : null,
    clock: app.clock,
    returnOrigin,
    nextId: createId,
    purchases: app.database.billingPurchases({
      purchase: canPurchaseClub,
      manage: canManageBilling,
      release: releaseAdmission('club-seats', releaseDefault),
    }),
    member,
    seats,
  });
  const ownMember = app.database.billingMember({
    manage: canManageBilling,
    purchase: canManageBilling,
    granted: () => false,
  });
  const createOrganization = (organizationId: string) =>
    organizationCommand({
      store: app.database.tabCommands,
      authorize,
      now: () => app.clock.now(),
      newId: () => organizationId,
    });

  return composeClubRoutes({
    boundary,
    configured: club !== null && stripe !== null,
    released: async (userId) => {
      try {
        return await flags('club-seats', userId);
      } catch {
        return false;
      }
    },
    seats,
    reads: app.database.clubSeatReads,
    billing: {
      checkout: billing.checkout,
      portal: billing.portal,
      changeSeats: billing.changeSeats,
      invoices: billing.invoices,
      ownPremium: async (subject) => {
        const source = await ownMember.read(subject);
        if (!source.evidence) return false;
        return subscriptionAccess(source.evidence, source.now).kind !== 'none';
      },
    },
    admitManager: (subject, organizationId) =>
      app.database.clubManagerAdmission.admit(
        subject,
        organizationId,
        (facts) =>
          decideClubManagerAdmission({
            subjectUserId: subject.userId,
            managerUserId: facts.managerUserId,
            paid:
              facts.evidence !== null &&
              subscriptionAccess(facts.evidence, facts.now).kind !== 'none',
            account: facts.account,
          }),
      ),
    createClub: async (subject, input: Omit<StartClub, 'seats'>) => {
      const organizationId = createId();
      try {
        const answer = await createOrganization(organizationId)(
          { kind: 'user', userId: subject.userId, actorId: subject.actorId },
          {
            version: 1,
            commandId: createId(),
            expected: {},
            command: {
              type: 'create-organization',
              kind: input.kind,
              name: input.name,
              handle: input.handle,
            },
          },
        );
        if (answer.kind === 'accepted') return { organizationId };
        return answer.kind === 'refused' && answer.refusal === 'handle-taken'
          ? { refusal: 'handle-taken' }
          : { refusal: 'not-allowed' };
      } catch (error) {
        // Only the evaluator's age refusal says why; anything else is neutral.
        if (error instanceof CommandDenied)
          return {
            refusal:
              error.reason === 'age-band' ? 'adults-only' : 'not-allowed',
          };
        throw error;
      }
    },
  });
}

/** clubs: club creation, seats, billing and invitations bind here (ADR 0148). */
export const clubComposition = defineComposition(
  'clubs',
  (app, { vendorFetch }) =>
    composeClubs(
      app,
      createBillingStripe(app.config.billing, vendorFetch),
      memberHttpBoundary(app),
    ),
);
