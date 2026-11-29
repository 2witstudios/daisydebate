/**
 * ISSUE-620: fly.realtime.toml's `release_command`. Fly runs it from the new image, with
 * this app's secrets (staged ones included), in a temporary machine before it
 * updates any machine; a refusal names the missing or malformed keys, never a
 * value, and aborts the deploy. The readers are the ones `app.ts` runs.
 */
import {
  readRealtimeConfig,
  readRealtimeTransportConfig,
  readTrustedProxyConfig,
  releaseCheck,
} from '@daisy/config';

process.exitCode = releaseCheck(
  'realtime',
  {
    realtime: readRealtimeConfig,
    transport: readRealtimeTransportConfig,
    ingress: readTrustedProxyConfig,
  },
  process.env,
  (line) => process.stdout.write(`${line}\n`),
);
