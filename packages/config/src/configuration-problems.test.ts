import { assert, describe, setupRitewayBun, test } from 'riteway/bun';
import { z } from 'zod';
import {
  configurationProblems,
  parseConfiguration,
  refusedKey,
  releaseCheck,
} from './configuration-problems';

setupRitewayBun();

const secret = 'value-that-must-never-print';

const schema = z
  .object({
    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),
    ROOM_POLICY: z
      .string()
      .transform((text) => JSON.parse(text) as unknown)
      .pipe(z.strictObject({ idleTimeoutMs: z.number().optional() })),
    MODE: z.string().optional(),
    PAIR_A: z.string().optional(),
    PAIR_B: z.string().optional(),
  })
  .superRefine((config, ctx) => {
    if ((config.PAIR_A === undefined) !== (config.PAIR_B === undefined))
      ctx.addIssue({ code: 'custom', path: [], message: 'both or neither' });
  });

const issuesOf = (env: Record<string, string | undefined>) => {
  const result = schema.safeParse(env);
  return result.success ? [] : result.error.issues;
};

describe('configurationProblems (ISSUE-620)', () => {
  test('splits absent keys from refused values, by name only', () => {
    const env = {
      DATABASE_URL: secret,
      MODE: undefined,
      ROOM_POLICY: JSON.stringify({ maxOpenRooms: 3 }),
    };
    assert({
      given:
        'a malformed URL, an absent one and the ISSUE-620 stale policy key',
      should:
        'name the absent key missing and the rest malformed, the unknown policy key under its variable',
      actual: configurationProblems(issuesOf(env), env),
      expected: {
        missing: ['REDIS_URL'],
        malformed: ['DATABASE_URL', 'ROOM_POLICY.maxOpenRooms'],
      },
    });
  });

  test('a blank value is present, so it is malformed, never missing', () => {
    const env = {
      DATABASE_URL: '',
      REDIS_URL: '  ',
      ROOM_POLICY: '{}',
      PAIR_A: 'x',
    };
    assert({
      given:
        'a database URL set to "", a Redis URL set to spaces and a half-set pair',
      should:
        'report both malformed, so the operator fixes the value rather than adds a key',
      actual: configurationProblems(issuesOf(env), env),
      expected: {
        missing: [],
        malformed: ['DATABASE_URL', 'REDIS_URL', '(combination)'],
      },
    });
  });
});

describe('parseConfiguration', () => {
  test('refuses with key names in its message and never a value', () => {
    const env = { DATABASE_URL: secret, ROOM_POLICY: '{}' };
    const message = (() => {
      try {
        parseConfiguration('server', schema, env);
        return 'accepted';
      } catch (error) {
        return (error as Error).message;
      }
    })();
    assert({
      given: 'an environment with a secret-shaped malformed value',
      should: 'name the keys in issue order and leave the value out',
      actual: message,
      expected: 'Invalid server configuration: DATABASE_URL, REDIS_URL',
    });
  });

  test('returns the parsed value when the environment is valid', () => {
    assert({
      given: 'a valid environment',
      should: 'answer the parsed configuration',
      actual: parseConfiguration('server', schema, {
        DATABASE_URL: 'postgres://db.invalid/daisy',
        REDIS_URL: 'redis://redis.invalid',
        ROOM_POLICY: '{}',
      }).ROOM_POLICY,
      expected: {},
    });
  });
});

describe('releaseCheck (ISSUE-620)', () => {
  const run = (
    readers: Parameters<typeof releaseCheck>[1],
    env: Record<string, string | undefined>,
  ) => {
    const lines: string[] = [];
    const exit = releaseCheck('web', readers, env, (line) => lines.push(line));
    return { exit, lines };
  };

  test('a valid environment passes and says which readers ran', () => {
    assert({
      given: 'readers that all accept the environment',
      should: 'exit 0 with one line naming them',
      actual: run({ server: () => ({}), auth: () => null }, {}),
      expected: {
        exit: 0,
        lines: ['web configuration valid (server, auth)'],
      },
    });
  });

  test('a refused environment fails naming keys, never values', () => {
    const env = { DATABASE_URL: secret, ROOM_POLICY: '{"maxOpenRooms":3}' };
    const result = run(
      {
        server: (input) => parseConfiguration('server', schema, input),
        ingress: (input) => {
          throw refusedKey('ingress', 'AUTH_TRUSTED_PROXIES', input);
        },
        start: () => {
          throw new Error(`Invalid LISTEN_HOST: ${secret}`);
        },
      },
      env,
    );
    assert({
      given:
        'a schema refusal, a one-key refusal and a reader failing with a value in its message',
      should:
        'exit 1, list each reader with its missing and malformed keys, and print no value',
      actual: [
        result.exit,
        result.lines,
        result.lines.join('\n').includes(secret),
      ],
      expected: [
        1,
        [
          'web configuration refused, so this release rolls out nowhere:',
          '  server: missing REDIS_URL; malformed DATABASE_URL, ROOM_POLICY.maxOpenRooms',
          '  ingress: missing AUTH_TRUSTED_PROXIES',
          '  start: failed to load (the error is not shown, it may hold a value)',
        ],
        false,
      ],
    });
  });
});
