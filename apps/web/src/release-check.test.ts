import { readFileSync } from 'node:fs';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';

setupRitewayBun();

const source = (path: string) =>
  readFileSync(new URL(path, import.meta.url), 'utf8');

/** Runs the release check as Fly's release machine would, with only `env`. */
const releaseCheck = async (env: Record<string, string>) => {
  const child = Bun.spawn(
    [process.execPath, new URL('./release-check.ts', import.meta.url).pathname],
    { env, stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, exit] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  return { stdout, exit };
};

describe('the web release check (ISSUE-620)', () => {
  test('refuses ISSUE-620 itself: a secret in the old shape of a stricter schema', async () => {
    const authSecret = 'stale-auth-secret-value-never-printed';
    const { stdout, exit } = await releaseCheck({
      NODE_ENV: 'production',
      DATABASE_URL:
        'postgres://daisy_web:db-password-never-printed@db.invalid/daisy',
      REDIS_URL: 'redis://redis.invalid:6379',
      PUBLIC_APP_URL: 'https://daisy.invalid',
      ROOM_POLICY: JSON.stringify({ maxOpenRooms: 3 }),
      BETTER_AUTH_SECRET: authSecret,
    });
    assert({
      given:
        'the app secrets still holding ROOM_POLICY.maxOpenRooms, which the new schema refuses',
      should:
        'exit non-zero, name the stale key and the missing mail secrets, and print no value',
      actual: [
        exit,
        stdout.includes('ROOM_POLICY.maxOpenRooms'),
        stdout.includes('mail: missing'),
        [authSecret, 'db-password-never-printed', 'maxOpenRooms":3'].some(
          (value) => stdout.includes(value),
        ),
      ],
      expected: [1, true, true, false],
    });
  });

  test('names an unparsable URL secret as malformed and never prints it', async () => {
    const pasted = '"postgres://daisy_web:pw-never-printed@db.invalid/daisy" ';
    const { stdout, exit } = await releaseCheck({
      NODE_ENV: 'production',
      DATABASE_URL: pasted,
      REDIS_URL: 'not a url either',
      PUBLIC_APP_URL: 'https://daisy.invalid',
    });
    assert({
      given:
        'a database secret pasted with quotes and a space, and a Redis URL that is no URL',
      should:
        'refuse both by name in the server reader, not as a failed load, and print neither value',
      actual: [
        exit,
        /server: [^\n]*malformed DATABASE_URL, REDIS_URL/.test(stdout),
        stdout.includes('server: failed to load'),
        ['pw-never-printed', 'not a url either'].some((value) =>
          stdout.includes(value),
        ),
      ],
      expected: [1, true, false, false],
    });
  });

  test('runs every configuration reader the web process runs', () => {
    const check = source('./release-check.ts');
    const composed = [
      ...source('./server/app.ts').matchAll(/\b(read[A-Z]\w*)\(env\)/g),
      ...source('./server/process-app.ts').matchAll(
        /\b(read[A-Z]\w*)\((?:process\.)?env\)/g,
      ),
    ].map((match) => match[1]!);
    assert({
      given: 'each read…(env) call in the web composition and its process edge',
      should: 'find it in the release check, so a new reader cannot drift',
      actual: [
        composed.length > 0,
        composed.filter((reader) => !check.includes(`${reader},`)),
      ],
      expected: [true, []],
    });
  });
});
