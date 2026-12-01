import { readFileSync } from 'node:fs';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';

setupRitewayBun();

const source = (path: string) =>
  readFileSync(new URL(path, import.meta.url), 'utf8');

describe('the admin release check (ISSUE-620)', () => {
  test('refuses a bad environment by key name, never by value', async () => {
    const attemptKey = 'short-attempt-key-never-printed';
    const child = Bun.spawn(
      [
        process.execPath,
        new URL('./release-check.ts', import.meta.url).pathname,
      ],
      {
        env: {
          NODE_ENV: 'production',
          ADMIN_ATTEMPT_KEY: attemptKey,
          ADMIN_ORIGIN: 'http://admin.invalid',
          CLICKHOUSE_URL: 'https://clickhouse.invalid',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const [stdout, exit] = await Promise.all([
      new Response(child.stdout).text(),
      child.exited,
    ]);
    assert({
      given:
        'no admin database, a short attempt key, a plain-HTTP origin and half of the log store pair',
      should:
        'exit non-zero, name every refused key of each reader in one pass and print no value',
      actual: [
        exit,
        /admin: refused [^\n]*ADMIN_DATABASE_URL[^\n]*ADMIN_ATTEMPT_KEY[^\n]*ADMIN_ORIGIN/.test(
          stdout,
        ),
        stdout.includes('log store: refused CLICKHOUSE_READER_PASSWORD'),
        stdout.includes(attemptKey),
      ],
      expected: [1, true, true, false],
    });
  });

  test('runs every configuration reader the admin runtime runs', () => {
    const check = source('./release-check.ts');
    const composed = [
      ...source('./server/runtime.ts').matchAll(
        /\b(read[A-Z]\w*)\(process\.env\)/g,
      ),
    ].map((match) => match[1]!);
    assert({
      given: 'each read…(process.env) call in server/runtime.ts',
      should: 'find it in the release check, so a new reader cannot drift',
      actual: [
        composed.length >= 3,
        composed.filter((reader) => !check.includes(`${reader},`)),
      ],
      expected: [true, []],
    });
  });
});
