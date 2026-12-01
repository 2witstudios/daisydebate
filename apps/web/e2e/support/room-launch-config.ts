import { resolve } from 'node:path';
import { launchLiveKit } from './launch-livekit';
import { defineConfig } from '@playwright/test';
import canonical from '../../playwright.config';
import { requireLaunchSlot } from './room-launch-slot';
import { launchWorkerEnv } from './room-launch-worker-policy';

const slot = requireLaunchSlot(
  resolve(import.meta.dirname, '../../../..'),
  process.env,
);
const web = resolve(import.meta.dirname, '../..');
const servers = Array.isArray(canonical.webServer)
  ? canonical.webServer
  : [canonical.webServer];
const projects = canonical.projects?.filter(
  (project) => project.name === 'chromium',
);
if (!projects?.length) throw new Error('Canonical Chromium project is missing');
export default defineConfig({
  ...canonical,
  testDir: resolve(import.meta.dirname, '..'),
  testMatch: [
    '**/room-launch.e2e.ts',
    '**/ballot.e2e.ts',
    '**/transcript-recovery.e2e.ts',
    '**/round-journeys.e2e.ts',
    '**/debate-room.e2e.ts',
    '**/round-commands.e2e.ts',
    '**/round-command-recovery.e2e.ts',
    '**/document-draft-recovery.e2e.ts',
    '**/document-manager.e2e.ts',
    '**/document-file-actions.e2e.ts',
    '**/resolution-strike.e2e.ts',
    '**/attendance.e2e.ts',
    '**/service-outage.e2e.ts',
    '**/round-media.e2e.ts',
    '**/round-media-recovery.e2e.ts',
    '**/post-round-call.e2e.ts',
    '**/round-media-source-isolation.e2e.ts',
    '**/round-media-lifecycle.e2e.ts',
    '**/media-stage.e2e.ts',
    '**/round-timing-skew.e2e.ts',
  ],
  testIgnore: [],
  use: {
    ...canonical.use,
    ignoreHTTPSErrors: false,
    // As the canonical suite: a failure keeps its trace, which the job's
    // artifact sanitizer redacts before upload; passing tests keep nothing.
    trace: 'retain-on-failure',
    video: 'off',
  },
  timeout: 120_000,
  outputDir: resolve(web, 'test-results'),
  reporter: [
    ['list'],
    [
      'json',
      { outputFile: resolve(web, 'test-results/room-launch-results.json') },
    ],
  ],
  projects: projects.map((project) => ({
    ...project,
    testIgnore: [],
    use: {
      ...project.use,
      channel: 'chromium',
      ignoreHTTPSErrors: false,
      launchOptions: {
        chromiumSandbox: true,
        args: ['--use-fake-device-for-media-stream'],
      },
      connectOptions: { wsEndpoint: process.env.PW_WS_ENDPOINT! },
    },
  })),
  webServer: servers.slice(0, 1).map((server) => {
    if (!server) throw new Error('Canonical browser server is missing');
    return {
      ...server,
      cwd: resolve(web, server.cwd ?? '.'),
      reuseExistingServer: false,
      ignoreHTTPSErrors: false,
      timeout: 120000,
      // Above the server's own 30 s drain of each child, so the suite ends
      // only once every Launch process has exited and freed the slot's ports
      // for the next proof in the job.
      gracefulShutdown: { signal: 'SIGTERM', timeout: 45_000 },
      // Its own log name: the realtime proofs that follow in the same job
      // reuse the slot's port and would overwrite server-<port>.log (ISSUE-510).
      command: server.command
        .replace('e2e/support/server.ts', 'e2e/support/room-launch-server.ts')
        .replace('test-results/server-', 'test-results/room-launch-server-'),
      env: {
        ...server.env,
        E2E_DATABASE_URL: process.env.E2E_DATABASE_URL!,
        MEDIA_WORKER_DATABASE_URL: process.env.MEDIA_WORKER_DATABASE_URL!,
        E2E_REDIS_URL: process.env.E2E_REDIS_URL!,
        E2E_REDIS_NAMESPACE: process.env.E2E_REDIS_NAMESPACE!,
        E2E_PORT: process.env.E2E_PORT!,
        AI_ROUND_BUSY_CAP: '4',
        REALTIME_PUBLIC_URL: `wss://localhost:${slot.port + 6}/ws`,
        ...launchWorkerEnv,
        NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS!,
        E2E_LOCAL_TLS_CERT: process.env.E2E_LOCAL_TLS_CERT!,
        E2E_LOCAL_TLS_KEY: process.env.E2E_LOCAL_TLS_KEY!,
        LIVEKIT_URL: launchLiveKit.url,
        LIVEKIT_PUBLIC_URL: `wss://localhost:${slot.port + 4}`,
        LIVEKIT_API_KEY: launchLiveKit.apiKey,
        LIVEKIT_API_SECRET: launchLiveKit.apiSecret,
      },
    };
  }),
});
