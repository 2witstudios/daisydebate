import { defineConfig, devices } from '@playwright/test';
import base, { resolveE2EPorts } from './playwright.config';
import { stripeWorldConfig } from './src/features/billing/stripe-test-world.test-support';

const servers = Array.isArray(base.webServer)
  ? base.webServer
  : base.webServer
    ? [base.webServer]
    : [];
const ports = resolveE2EPorts(process.env);

/**
 * The billing browser run (LAUNCH-4.8): the production server in launch
 * configuration. Stripe is configured with fixture values and answered by a
 * Stripe test world (e2e/support/stripe-world-control.ts), the beta grant no
 * longer counts as Premium, and the spec opens pricing-page and
 * premium-checkout itself. A separate run, so the ordinary suite keeps an
 * unconfigured billing and its own CSP.
 */
export default defineConfig({
  ...base,
  testMatch: '**/billing-journey.e2e.ts',
  // This second run must preserve the ordinary suite's selection evidence.
  outputDir: 'test-results/billing-journey',
  reporter: process.env.CI
    ? [
        ['list'],
        [
          'html',
          { open: 'never', outputFolder: 'playwright-report/billing-journey' },
        ],
        ['json', { outputFile: 'test-results/billing-journey/results.json' }],
      ]
    : 'list',
  projects: [
    {
      name: 'billing-journey',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: ['--ignore-certificate-errors'] },
      },
    },
  ],
  webServer: servers.map((server, index) =>
    index === 0
      ? {
          ...server,
          reuseExistingServer: false,
          env: {
            ...server.env,
            STRIPE_SECRET_KEY: stripeWorldConfig.secretKey,
            STRIPE_WEBHOOK_SECRET: stripeWorldConfig.webhookSecret,
            STRIPE_PREMIUM_PRICE_ID: stripeWorldConfig.premiumPriceId,
            STRIPE_PORTAL_CONFIGURATION_ID:
              stripeWorldConfig.portalConfigurationId,
            PREMIUM_BETA_GRANT: 'false',
            E2E_STRIPE_PORT: String(ports.stripe),
          },
        }
      : server,
  ),
});
