import { tableBody, uncommented } from './deploy-config-text';

/** ISSUE-620 (ADR 0940): the release command of an app built from apps/web/Dockerfile. */
export const releaseCheckCommand = (app: string) =>
  `bun /app/${app}/src/release-check.ts`;

/**
 * Pure check: does a Daisy-built app's `[deploy]` table run exactly its own
 * release check, which exists? Without one, a configuration the new image
 * refuses crash-loops the machines it replaced (ISSUE-620); anything else
 * there could be a migration, which would put the owner credential among
 * the app's secrets (ISSUE-102, ADR 0041). Only the release-only migrators
 * migrate.
 */
export function findReleaseCheckProblem(input: {
  readonly file: string;
  readonly toml: string;
  /** The app's directory, `apps/web`. */
  readonly app: string;
  readonly read: (path: string) => string | undefined;
}): string | null {
  const expected = releaseCheckCommand(input.app);
  const deploy = tableBody(input.toml, '[deploy]');
  const command = uncommented((deploy ?? []).join('\n')).match(
    /^\s*release_command\s*=\s*"([^"]*)"\s*$/m,
  )?.[1];
  if (command !== expected)
    return `${input.file} must run its configuration check as [deploy] release_command = "${expected}" (ISSUE-620), and never a migration${command === undefined ? '' : `; it runs "${command}"`}`;
  return input.read(`${input.app}/src/release-check.ts`) === undefined
    ? `${input.file} runs ${input.app}/src/release-check.ts, which does not exist`
    : null;
}
