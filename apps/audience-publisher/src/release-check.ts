/**
 * ISSUE-620: fly.audience-publisher.toml's `release_command`. Fly runs it from the new image, with
 * this app's secrets (staged ones included), in a temporary machine before it
 * updates any machine; a refusal names the missing or malformed keys, never a
 * value, and aborts the deploy.
 */
import { releaseCheck } from '@daisy/config';
import { readPublisherConfig } from './config';

process.exitCode = releaseCheck(
  'audience publisher',
  { 'audience publisher': readPublisherConfig },
  process.env,
  (line) => process.stdout.write(`${line}\n`),
);
