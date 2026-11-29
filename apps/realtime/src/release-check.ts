/**
 * ISSUE-620: fly.realtime.toml's `release_command`. Fly runs it from the new image, with
 * this app's secrets (staged ones included), in a temporary machine before it
 * updates any machine; a refusal names the missing or malformed keys, never a
 * value, and aborts the deploy. The readers are the ones `app.ts` and `start.ts` run.
 */
import {
  readRealtimeConfig,
  readRealtimeTransportConfig,
  readTrustedProxyConfig,
  releaseCheck,
} from '@daisy/config';
import { DEFAULT_REALTIME_PORT, parseHostname, parsePort } from './port';

process.exitCode = releaseCheck(
  'realtime',
  {
    realtime: readRealtimeConfig,
    transport: readRealtimeTransportConfig,
    ingress: readTrustedProxyConfig,
    // start.ts's listener settings, with the same default.
    listener: (env) => [
      parsePort(env.REALTIME_PORT, DEFAULT_REALTIME_PORT),
      parseHostname(env.REALTIME_HOST),
    ],
  },
  process.env,
  (line) => process.stdout.write(`${line}\n`),
);
