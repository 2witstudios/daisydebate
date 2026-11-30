import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** The bot release flags a suite opens for its own accounts (ADR 0921, ADR 0950). */
export type BotRelease = 'bot-debates' | 'bot-interjections';

/**
 * Opens bot debates (`bot-debates`, ADR 0921), and with them bot
 * interjections when asked (`bot-interjections`, ADR 0950), for these
 * accounts through a Bun worker on the e2e database: the browser suite's
 * stand-in for an operator granting the account override. Without it a bot
 * debate is Coming soon, as it is for every ordinary member, and a Round's
 * freeze records bots taking no part in points.
 */
export function releaseBotDebates(
  emails: readonly string[],
  releases: readonly BotRelease[] = ['bot-debates'],
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'bun',
      [fileURLToPath(new URL('./bot-debates-worker.ts', import.meta.url))],
      { timeout: 30000, maxBuffer: 4096 },
      (error) =>
        error ? reject(new Error('Bot debates override refused')) : resolve(),
    );
    child.stdin?.end(JSON.stringify({ emails, releases }));
  });
}
