/**
 * ISSUE-620: fly.toml's `release_command`. Fly runs it from the new image, with
 * this app's secrets (staged ones included), in a temporary machine before it
 * updates any machine; a refusal names the missing or malformed keys, never a
 * value, and aborts the deploy. The readers are every one the web process
 * runs, at boot or on first use (`server/app.ts`, `server/process-app.ts`).
 */
import {
  readAuthConfig,
  readMailConfig,
  readServerConfig,
  releaseCheck,
} from '@daisy/config';
import { readDevMailFile } from './features/mail/dev-capture';
import { readStartOptions } from './server/start-options';

process.exitCode = releaseCheck(
  'web',
  {
    server: readServerConfig,
    auth: readAuthConfig,
    mail: readMailConfig,
    'mail capture': readDevMailFile,
    start: readStartOptions,
  },
  process.env,
  (line) => process.stdout.write(`${line}\n`),
);
