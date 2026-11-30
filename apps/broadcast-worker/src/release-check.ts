/**
 * ISSUE-620: fly.broadcast-worker.toml's `release_command`. Fly runs it from the new image, with
 * this app's secrets (staged ones included), in a temporary machine before it
 * updates any machine; a refusal names the missing or malformed keys, never a
 * value, and aborts the deploy.
 */
import { releaseCheck } from '@daisy/config';
import { readWorkerConfig } from './config';

process.exitCode = releaseCheck(
  'broadcast worker',
  { 'broadcast worker': readWorkerConfig },
  process.env,
  (line) => process.stdout.write(`${line}\n`),
);
