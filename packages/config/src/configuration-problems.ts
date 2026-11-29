import type { z } from 'zod';

type Env = Readonly<Record<string, string | undefined>>;

/**
 * ISSUE-620: what a refused environment lacks or got wrong, by key name and
 * never by value. A key is missing when the environment does not hold it at
 * all; any other refusal of it is malformed, a blank value and cross-field
 * refinements included.
 */
type ConfigurationProblems = {
  readonly missing: readonly string[];
  readonly malformed: readonly string[];
};

/** A refinement over the whole object, with no key of its own. */
const WHOLE = '(combination)';

const keyOf = (issue: z.core.$ZodIssue): string =>
  issue.path.length === 0 ? WHOLE : issue.path.map(String).join('.');

/**
 * The keys one issue refuses: its path, or, for keys a strict object does not
 * know (ISSUE-620's `ROOM_POLICY.maxOpenRooms`), each such key under its path.
 */
const keysOf = (issue: z.core.$ZodIssue): readonly string[] =>
  issue.code === 'unrecognized_keys'
    ? issue.keys.map((key) => [...issue.path.map(String), key].join('.'))
    : [keyOf(issue)];

/**
 * Absent, not blank: a key set to "" is present and refused (a blank
 * MIGRATION_DATABASE_URL on web is still a forbidden key, not one to add).
 */
const isAbsent = (env: Env, key: string) => env[key] === undefined;

/** The names in their first order, each once. */
const unique = (names: readonly string[]) => [...new Set(names)];

/** Pure: names each refused key once, as missing or malformed. */
export function configurationProblems(
  issues: readonly z.core.$ZodIssue[],
  env: Env,
): ConfigurationProblems {
  // Only a top-level variable with no value is missing; a nested key
  // (`ROOM_POLICY.maxOpenRooms`) belongs to a value that is present.
  const missing = unique(
    issues
      .filter(
        (issue) =>
          issue.path.length === 1 && isAbsent(env, String(issue.path[0])),
      )
      .map(keyOf),
  );
  return {
    missing,
    malformed: unique(issues.flatMap(keysOf)).filter(
      (key) => !missing.includes(key),
    ),
  };
}

/**
 * A configuration reader's refusal: the scope it read ("server", "auth") and
 * its problems. The message lists names only, so it is safe in a log line or a
 * crash, and a release check reads the problems themselves. Its `name` stays
 * `Error`: a boot crash reads exactly as it did.
 */
class InvalidConfigurationError extends Error {
  readonly problems: ConfigurationProblems;

  constructor(
    scope: string,
    problems: ConfigurationProblems,
    listed: readonly string[] = [...problems.missing, ...problems.malformed],
  ) {
    super(`Invalid ${scope} configuration: ${listed.join(', ')}`);
    this.problems = problems;
  }
}

/**
 * The refusal for a failed schema parse. `describe` words each issue in the
 * message (default: its key); the problems always carry bare key names.
 */
export const refusedConfiguration = (
  scope: string,
  issues: readonly z.core.$ZodIssue[],
  env: Env,
  describe: (issue: z.core.$ZodIssue) => string = keyOf,
): InvalidConfigurationError =>
  new InvalidConfigurationError(
    scope,
    configurationProblems(issues, env),
    issues.map(describe),
  );

/**
 * The refusal of one named key, missing or malformed by its presence. A fixed
 * `reason` ("must be an absolute path") may follow the key in the message.
 */
export const refusedKey = (
  scope: string,
  key: string,
  env: Env,
  reason?: string,
): InvalidConfigurationError =>
  new InvalidConfigurationError(
    scope,
    isAbsent(env, key)
      ? { missing: [key], malformed: [] }
      : { missing: [], malformed: [key] },
    [reason ? `${key} ${reason}` : key],
  );

/** The refusal of several named keys at once, each missing or malformed by its presence. */
export const refusedKeys = (
  scope: string,
  keys: readonly string[],
  env: Env,
): InvalidConfigurationError =>
  new InvalidConfigurationError(scope, {
    missing: keys.filter((key) => isAbsent(env, key)),
    malformed: keys.filter((key) => !isAbsent(env, key)),
  });

/** Parses `env` with `schema`, or throws its refusal naming keys only. */
export function parseConfiguration<S extends z.ZodType>(
  scope: string,
  schema: S,
  env: Env,
): z.output<S> {
  const result = schema.safeParse(env);
  if (!result.success)
    throw refusedConfiguration(scope, result.error.issues, env);
  return result.data;
}

/** One reader the release check runs, by the name its output uses. */
type ConfigurationReader = (env: Env) => unknown;

/**
 * One reader's refusal: its problems by name, or `failed` when it threw
 * something other than a configuration refusal, whose message is never shown
 * because it might hold a value.
 */
type ReaderRefusal =
  | {
      readonly kind: 'refused';
      readonly reader: string;
      readonly problems: ConfigurationProblems;
    }
  | { readonly kind: 'failed'; readonly reader: string };

const refusalOf = (
  reader: string,
  read: ConfigurationReader,
  env: Env,
): ReaderRefusal | null => {
  try {
    read(env);
    return null;
  } catch (error) {
    return error instanceof InvalidConfigurationError
      ? { kind: 'refused', reader, problems: error.problems }
      : { kind: 'failed', reader };
  }
};

/**
 * ISSUE-620: runs every reader an app's process uses against one environment
 * and returns each refusal; none means the environment is valid. Pure apart
 * from what the readers themselves do, which is parse.
 */
const checkConfiguration = (
  readers: Readonly<Record<string, ConfigurationReader>>,
  env: Env,
): readonly ReaderRefusal[] =>
  Object.entries(readers).flatMap(([reader, read]) => {
    const refusal = refusalOf(reader, read, env);
    return refusal ? [refusal] : [];
  });

const problemText = ({ missing, malformed }: ConfigurationProblems) =>
  [
    ...(missing.length ? [`missing ${missing.join(', ')}`] : []),
    ...(malformed.length ? [`malformed ${malformed.join(', ')}`] : []),
  ].join('; ');

/** The release check's output lines: key names and reader names, never a value. */
function describeConfigurationCheck(
  app: string,
  readers: readonly string[],
  refusals: readonly ReaderRefusal[],
): readonly string[] {
  if (refusals.length === 0)
    return [`${app} configuration valid (${readers.join(', ')})`];
  return [
    `${app} configuration refused, so this release rolls out nowhere:`,
    ...refusals.map((refusal) =>
      refusal.kind === 'refused'
        ? `  ${refusal.reader}: ${problemText(refusal.problems)}`
        : `  ${refusal.reader}: failed to load (the error is not shown, it may hold a value)`,
    ),
  ];
}

/**
 * ISSUE-620: an app's release check, the `release_command` Fly runs from the
 * new image with the app's own secrets (staged ones included) in a temporary
 * machine before it updates any machine. Writes one line per refusal, names
 * only, and answers the exit code: non-zero aborts the deploy with every
 * machine left on the release it was running.
 */
export function releaseCheck(
  app: string,
  readers: Readonly<Record<string, ConfigurationReader>>,
  env: Env,
  write: (line: string) => void,
): 0 | 1 {
  const refusals = checkConfiguration(readers, env);
  for (const line of describeConfigurationCheck(
    app,
    Object.keys(readers),
    refusals,
  ))
    write(line);
  return refusals.length === 0 ? 0 : 1;
}
