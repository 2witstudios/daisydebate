import { readFileSync } from 'node:fs';
import { assert, describe, setupRitewayBun, test } from 'riteway/bun';

setupRitewayBun();

const source = (path: string) =>
  readFileSync(new URL(path, import.meta.url), 'utf8');

describe('the realtime release check (ISSUE-620)', () => {
  test('refuses a listener setting start.ts would refuse, by name only', async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        new URL('./release-check.ts', import.meta.url).pathname,
      ],
      {
        env: {
          NODE_ENV: 'production',
          REALTIME_PORT: '70000',
          REALTIME_HOST: 'not-an-address',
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
      given: 'an out-of-range REALTIME_PORT and a hostname that is no address',
      should:
        'exit non-zero naming the first refused listener key, never its value',
      actual: [
        exit,
        stdout.includes('listener: malformed REALTIME_PORT'),
        ['70000', 'not-an-address'].some((value) => stdout.includes(value)),
      ],
      expected: [1, true, false],
    });
  });

  test('runs every reader and parser the realtime process runs', () => {
    const check = source('./release-check.ts');
    const composed = [
      ...source('./app.ts').matchAll(/\b(read[A-Z]\w*)\(env\)/g),
      ...source('./start.ts').matchAll(/\b(parse[A-Z]\w*)\(process\.env\./g),
    ].map((match) => match[1]!);
    assert({
      given: 'each read…(env) in app.ts and parse…(process.env.…) in start.ts',
      should: 'find it in the release check, so a new reader cannot drift',
      actual: [
        composed.length >= 5,
        composed.filter(
          (reader) =>
            !check.includes(`${reader}(`) && !check.includes(`${reader},`),
        ),
      ],
      expected: [true, []],
    });
  });
});
