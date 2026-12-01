/**
 * ISSUE-620: fly.log-shipper.toml's `release_command`. Fly runs it from the new image, with
 * this app's secrets (staged ones included), in a temporary machine before it
 * updates any machine; a refusal names the missing or malformed keys, never a
 * value, and aborts the deploy.
 */
import { releaseCheck } from '@daisy/config';
import { readShipperConfig } from './config';

process.exitCode = releaseCheck(
  'log shipper',
  { 'log shipper': readShipperConfig },
  process.env,
  (line) => process.stdout.write(`${line}\n`),
);
