/**
 * ISSUE-620: fly.media-worker.toml's `release_command`. Fly runs it from the new image, with
 * this app's secrets (staged ones included), in a temporary machine before it
 * updates any machine; a refusal names the missing or malformed keys, never a
 * value, and aborts the deploy.
 */
import { readMediaWorkerConfig, releaseCheck } from '@daisy/config';

process.exitCode = releaseCheck(
  'media worker',
  { 'media worker': readMediaWorkerConfig },
  process.env,
  (line) => process.stdout.write(`${line}\n`),
);
