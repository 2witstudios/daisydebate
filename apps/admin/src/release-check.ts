/**
 * ISSUE-620: fly.admin.toml's `release_command`. Fly runs it from the new
 * image, with this app's secrets (staged ones included), in a temporary
 * machine before it updates the admin machine; a refusal aborts the deploy.
 * The readers are the ones `server/runtime.ts` runs. Each refuses with
 * "Invalid admin configuration: <keys>", names only, so that list is what
 * prints; any other failure prints no message, which might hold a value. The
 * admin app takes `@daisy/config` for tests only (ADR 0043), so this check is
 * its own.
 */
import {
  readAdminConfig,
  readLogStoreConfig,
  readOperatorClientConfig,
} from './config';

const REFUSAL = 'Invalid admin configuration: ';

const readers = {
  admin: readAdminConfig,
  'operator client': readOperatorClientConfig,
  'log store': readLogStoreConfig,
} as const;

const refusals = Object.entries(readers).flatMap(([reader, read]) => {
  try {
    read(process.env);
    return [];
  } catch (error) {
    return error instanceof Error && error.message.startsWith(REFUSAL)
      ? [`  ${reader}: refused ${error.message.slice(REFUSAL.length)}`]
      : [
          `  ${reader}: failed to load (the error is not shown, it may hold a value)`,
        ];
  }
});

process.stdout.write(
  refusals.length === 0
    ? `admin configuration valid (${Object.keys(readers).join(', ')})\n`
    : `admin configuration refused, so this release rolls out nowhere:\n${refusals.join('\n')}\n`,
);
process.exitCode = refusals.length === 0 ? 0 : 1;
