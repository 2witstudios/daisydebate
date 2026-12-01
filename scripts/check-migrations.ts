import { sha256Hex } from '@daisy/digest';
import { resolve } from 'node:path';

import {
  isGeneratedName,
  readGeneratedNameWords,
  type GeneratedNameWords,
} from './migration-names';
import { findRewriteProblems } from './migration-rewrites';
import { isIsoDate, reviewDateStatus, utcToday } from './review-date';

/**
 * `bun migrations:check` (ADR 0038): the drizzle-kit 1.0 migration folder
 * is `packages/db/migrations/<14-digit timestamp>_<name>/` holding exactly
 * `migration.sql` and `snapshot.json`, applied in name order. This check
 * reads the committed trees of HEAD and its merge base with the base ref
 * and fails anything the migrator would silently skip or that rewrites
 * shared history.
 */

const migrationsDir = 'packages/db/migrations';
/**
 * Every migration folder the guard covers: the participant database's and
 * the admin app's own (ADR 0077). Each is checked on its own, with the same
 * drizzle-kit 1.0 layout and history rules.
 */
export const migrationFolders = [
  migrationsDir,
  'apps/admin/src/db/migrations',
] as const;
const root = resolve(import.meta.dir, '..');
const tagPattern = /^\d{14}_[a-z0-9_]+$/;
/** drizzle-kit 1.0's `prevIds` entry for the first migration. */
const originSnapshotId = '00000000-0000-0000-0000-000000000000';

export type MigrationProblemCode =
  | 'STRAY_FILE'
  | 'ORPHAN_SNAPSHOT'
  | 'MISSING_SNAPSHOT'
  | 'DUPLICATE_TIMESTAMP'
  | 'TRUNCATED_HISTORY'
  | 'REWRITTEN_HISTORY'
  | 'REWRITTEN_SQL'
  | 'REWRITTEN_SNAPSHOT'
  | 'BROKEN_CHAIN'
  | 'BASE_LAYOUT'
  | 'EXPIRED_SANCTION'
  | 'INVALID_SANCTION'
  | 'UNPROVEN_REWRITE'
  | 'PENDING_TRIGGER_HAZARD'
  | 'GENERATED_NAME'
  | 'MISSING_BASELINE';

export type MigrationProblem = {
  readonly code: MigrationProblemCode;
  readonly detail: string;
};

/** One committed file under the migrations folder: its path there and blob id. */
export type TreeFile = { readonly path: string; readonly blob: string };

export type Migration = {
  readonly tag: string;
  readonly sql: string;
  readonly snapshot: string;
};

export type SnapshotLink = {
  readonly tag: string;
  readonly id: string;
  readonly prevIds: readonly string[];
};

/**
 * A baseline that replaces every base folder up to `cutoff` with the one
 * folder `tag`. `supersededHash` fingerprints the replaced folders as the
 * base tree holds them, so the sanction is inert once the baseline lands.
 */
export type SanctionedBaseline = {
  readonly tag: string;
  readonly cutoff: string;
  readonly supersededHash: string;
  readonly adr: string;
  /** Untrusted policy-file value; only a valid, unexpired ISO date excuses. */
  readonly reviewBy?: unknown;
};

/**
 * A merged folder that applied nowhere, moved to a later stamp with its SQL
 * unchanged: the one forward fix for a folder stamped before migrations a
 * database already applied (the migrator would skip it) or chained on a
 * parent another merged folder already claimed. It excuses only `from`
 * missing from the branch, and only while the branch holds `to` as a new
 * folder with the same `migration.sql` blob; inert once `from` leaves the base.
 */
type SanctionedRestamp = {
  readonly from: string;
  readonly to: string;
  readonly adr: string;
  /** Untrusted policy-file value; only a valid, unexpired ISO date excuses. */
  readonly reviewBy?: unknown;
};

export type MigrationCheckReport = {
  readonly ok: boolean;
  readonly sanctioned: boolean;
  readonly baseRef: string;
  readonly baseCount: number;
  readonly headCount: number;
  readonly problems: readonly MigrationProblem[];
};

export const parseBaseRef = (argv: readonly string[]): string =>
  argv.slice(2).find((arg) => !arg.startsWith('--')) ?? 'origin/main';

/** Parses `git ls-tree -r <ref> -- packages/db/migrations` output. */
export function parseLsTree(
  output: string,
  dir: string = migrationsDir,
): readonly TreeFile[] {
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [meta = '', path = ''] = line.split('\t');
      const blob = meta.split(' ')[2] ?? '';
      return { path: path.slice(`${dir}/`.length), blob };
    });
}

/**
 * The migrations a tree holds, in apply order, and every file the migrator
 * would skip: anything outside `<tag>/migration.sql` and `<tag>/snapshot.json`
 * (the drizzle-kit 0.x `meta/` journal included), a snapshot with no SQL
 * beside it, and SQL with no snapshot for the next `generate` to diff.
 */
export function readMigrations(
  files: readonly TreeFile[],
  dir: string = migrationsDir,
): {
  readonly migrations: readonly Migration[];
  readonly problems: readonly MigrationProblem[];
} {
  const problems: MigrationProblem[] = [];
  const byTag = new Map<string, { sql?: string; snapshot?: string }>();
  for (const { path, blob } of files) {
    const [tag = '', file, ...rest] = path.split('/');
    const kind =
      file === 'migration.sql'
        ? 'sql'
        : file === 'snapshot.json'
          ? 'snapshot'
          : undefined;
    if (!tagPattern.test(tag) || kind === undefined || rest.length > 0) {
      problems.push({
        code: 'STRAY_FILE',
        detail: `${dir}/${path} is not <timestamp>_<name>/migration.sql or snapshot.json; the migrator never reads it`,
      });
      continue;
    }
    byTag.set(tag, { ...byTag.get(tag), [kind]: blob });
  }
  const migrations: Migration[] = [];
  for (const [tag, { sql, snapshot }] of [...byTag].sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    if (sql === undefined)
      problems.push({
        code: 'ORPHAN_SNAPSHOT',
        detail: `${dir}/${tag}/snapshot.json has no migration.sql beside it`,
      });
    else if (snapshot === undefined)
      problems.push({
        code: 'MISSING_SNAPSHOT',
        detail: `${dir}/${tag}/migration.sql has no snapshot.json beside it`,
      });
    else migrations.push({ tag, sql, snapshot });
  }
  const stamps = new Map<string, string>();
  for (const { tag } of migrations) {
    const stamp = tag.slice(0, 14);
    const other = stamps.get(stamp);
    if (other)
      problems.push({
        code: 'DUPLICATE_TIMESTAMP',
        detail: `${other} and ${tag} share the timestamp ${stamp}`,
      });
    stamps.set(stamp, tag);
  }
  return { migrations, problems };
}

/** Shared migrations must stay exactly as committed on the base, in order. */
export function findHistoryProblems(
  base: readonly Migration[],
  head: readonly Migration[],
): readonly MigrationProblem[] {
  return base.flatMap((migration, index): MigrationProblem[] => {
    const current = head[index];
    if (current === undefined)
      return [
        {
          code: 'TRUNCATED_HISTORY',
          detail: `base migration ${migration.tag} is missing from this branch`,
        },
      ];
    if (current.tag !== migration.tag)
      return [
        {
          code: 'REWRITTEN_HISTORY',
          detail: `base migration ${migration.tag} no longer at position ${index} (found ${current.tag})`,
        },
      ];
    return [
      ...(current.sql === migration.sql
        ? []
        : [
            {
              code: 'REWRITTEN_SQL' as const,
              detail: `shared migration ${migration.tag}/migration.sql was rewritten on this branch`,
            },
          ]),
      ...(current.snapshot === migration.snapshot
        ? []
        : [
            {
              code: 'REWRITTEN_SNAPSHOT' as const,
              detail: `shared migration ${migration.tag}/snapshot.json was rewritten on this branch`,
            },
          ]),
    ];
  });
}

/** Each snapshot names its predecessor's id in `prevIds`; the first names none. */
export function findChainProblems(
  links: readonly SnapshotLink[],
): readonly MigrationProblem[] {
  return links.flatMap(({ tag, prevIds }, index): MigrationProblem[] => {
    const expected = index === 0 ? originSnapshotId : links[index - 1]?.id;
    return expected !== undefined && prevIds.includes(expected)
      ? []
      : [
          {
            code: 'BROKEN_CHAIN',
            detail: `${tag}/snapshot.json prevIds ${JSON.stringify(prevIds)} does not name ${expected ?? 'its predecessor'}`,
          },
        ];
  });
}

export function parseSnapshotLink(tag: string, json: string): SnapshotLink {
  const parsed = JSON.parse(json) as { id?: unknown; prevIds?: unknown };
  const prevIds = Array.isArray(parsed.prevIds)
    ? parsed.prevIds.filter((id): id is string => typeof id === 'string')
    : [];
  return { tag, id: typeof parsed.id === 'string' ? parsed.id : '', prevIds };
}

/**
 * The fingerprint a squash sanction records: every committed path and blob
 * under the migrations folder at the replaced base, whatever its layout.
 */
export const migrationsFingerprint = (files: readonly TreeFile[]): string => {
  const listing = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : 1))
    .map(({ path, blob }) => `${blob} ${path}`)
    .join('\n');
  return `sha256:${sha256Hex(listing)}`;
};

export const baselinesPath = 'policy/migration-baselines.json';
export const restampsPath = 'policy/migration-restamps.json';

/** Same rule as `bun policy`: a sanction is live through its reviewBy day. */
const sanctionProblem = (
  { adr, reviewBy }: Pick<SanctionedBaseline, 'adr' | 'reviewBy'>,
  today: string,
  path: string = baselinesPath,
): MigrationProblem | null => {
  if (!isIsoDate(reviewBy))
    return {
      code: 'INVALID_SANCTION',
      detail: `${path} sanction for this base needs an ISO reviewBy date (YYYY-MM-DD); an undated sanction never excuses a rewrite`,
    };
  if (reviewDateStatus(reviewBy, today) === 'expired')
    return {
      code: 'EXPIRED_SANCTION',
      detail: `${path} sanction for this base expired on ${reviewBy} (today is ${today}); renew it through ${adr} or drop the rewrite`,
    };
  return null;
};

/**
 * The base history a live restamp leaves shared: every base folder but the
 * `from` of a sanction the branch carries out (`from` gone, `to` new with
 * the same SQL blob). A matching sanction that is not live is reported.
 */
export const restampedHistory = (
  base: readonly Migration[],
  head: readonly Migration[],
  restamps: readonly SanctionedRestamp[],
  today: string,
): {
  readonly shared: readonly Migration[];
  readonly problems: readonly MigrationProblem[];
} => {
  const baseTags = new Set(base.map(({ tag }) => tag));
  const headByTag = new Map(
    head.map((migration) => [migration.tag, migration]),
  );
  const carried = restamps.filter(({ from, to }) => {
    const moved = base.find(({ tag }) => tag === from);
    return (
      moved !== undefined &&
      !headByTag.has(from) &&
      !baseTags.has(to) &&
      headByTag.get(to)?.sql === moved.sql
    );
  });
  const problems = carried
    .map((restamp) => sanctionProblem(restamp, today, restampsPath))
    .filter((problem) => problem !== null);
  const excused = new Set(
    carried
      .filter((restamp) => sanctionProblem(restamp, today) === null)
      .map(({ from }) => from),
  );
  return { shared: base.filter(({ tag }) => !excused.has(tag)), problems };
};

/** The base folders a baseline replaces: up to its cut-off, but itself. */
const supersededBy = (
  files: readonly TreeFile[],
  { tag, cutoff }: Pick<SanctionedBaseline, 'tag' | 'cutoff'>,
) =>
  files.filter(({ path }) => {
    const folder = path.split('/')[0] ?? '';
    return folder <= cutoff && folder !== tag;
  });

/**
 * A sanctioned baseline (ADR 0023, ADR 0038, ADR 0913) is the one allowed
 * way to replace committed history. It excuses exactly the base folders it
 * superseded, which the branch replaces with the baseline as its first
 * folder; every base folder after the cut-off is still shared history. The
 * new tree must still be valid on its own, and a folder drizzle-kit named is
 * refused anywhere in it.
 */
export function evaluateMigrations(options: {
  readonly baseFiles: readonly TreeFile[];
  readonly headFiles: readonly TreeFile[];
  readonly headLinks: readonly SnapshotLink[];
  readonly baselines: readonly SanctionedBaseline[];
  readonly restamps?: readonly SanctionedRestamp[];
  readonly words: GeneratedNameWords;
  /** UTC calendar day (YYYY-MM-DD), injected by the caller. */
  readonly today: string;
  readonly dir?: string;
}): {
  readonly problems: readonly MigrationProblem[];
  readonly sanctioned: boolean;
  readonly baseCount: number;
  readonly headCount: number;
} {
  const base = readMigrations(options.baseFiles, options.dir);
  const head = readMigrations(options.headFiles, options.dir);
  const baseTags = new Set(base.migrations.map(({ tag }) => tag));
  const own = [
    ...head.problems,
    ...findChainProblems(options.headLinks),
    // Only a folder new on this branch can still take a name; a shared one
    // is history, and renaming it would rewrite that history.
    ...head.migrations
      .filter(
        ({ tag }) => !baseTags.has(tag) && isGeneratedName(tag, options.words),
      )
      .map(({ tag }) => ({
        code: 'GENERATED_NAME' as const,
        detail: `${tag} carries a name drizzle-kit drew; name the change with bun db:generate --name <what it does>`,
      })),
  ];
  const counts = {
    baseCount: base.migrations.length,
    headCount: head.migrations.length,
  };
  if (base.problems.length > 0)
    return {
      problems: [
        ...own,
        {
          code: 'BASE_LAYOUT',
          detail: `the base ref's migrations are not in the drizzle-kit 1.0 layout (${base.problems.length} unreadable files); rebase onto it`,
        },
      ],
      sanctioned: false,
      ...counts,
    };
  const matching = options.baselines.filter((baseline) => {
    const superseded = supersededBy(options.baseFiles, baseline);
    return (
      superseded.length > 0 &&
      migrationsFingerprint(superseded) === baseline.supersededHash
    );
  });
  const live = matching.find(
    (baseline) => sanctionProblem(baseline, options.today) === null,
  );
  const restamped = restampedHistory(
    base.migrations,
    head.migrations,
    options.restamps ?? [],
    options.today,
  );
  if (live === undefined)
    return {
      problems: [
        ...own,
        ...restamped.problems,
        ...findHistoryProblems(restamped.shared, head.migrations),
        ...matching
          .map((baseline) => sanctionProblem(baseline, options.today))
          .filter((problem) => problem !== null),
      ],
      sanctioned: false,
      ...counts,
    };
  const shared = restamped.shared.filter(({ tag }) => tag > live.cutoff);
  return {
    problems: [
      ...own,
      ...restamped.problems,
      ...(head.migrations[0]?.tag === live.tag
        ? findHistoryProblems(shared, head.migrations.slice(1))
        : [
            {
              code: 'MISSING_BASELINE' as const,
              detail: `the sanctioned baseline ${live.tag} must be this branch's first migration; it replaces every base folder through ${live.cutoff}`,
            },
          ]),
    ],
    sanctioned: true,
    ...counts,
  };
}

export function formatMigrationCheckReport(
  report: MigrationCheckReport,
  json: boolean,
): string {
  if (json) return `${JSON.stringify(report, null, 2)}\n`;
  if (report.ok)
    return [
      `Migrations: PASS (${report.headCount} committed, base ${report.baseCount} from ${report.baseRef})`,
      ...(report.sanctioned
        ? [
            `  Sanctioned baseline applied (${baselinesPath});`,
            '  every local and test database resets once; staging adopts it',
            '  with bun db:adopt-baseline (docs/operations/database.md).',
          ]
        : []),
      '',
    ].join('\n');
  return [
    'Migrations: FAIL',
    ...report.problems.map(({ code, detail }) => `  ${code}: ${detail}`),
    '  Applied migrations are immutable: never rewrite, reorder, or remove',
    '  committed migrations. Rebase onto the base ref, then regenerate the',
    '  conflicting tail with `bun db:generate` as a forward correction.',
    '',
  ].join('\n');
}

async function git(args: readonly string[]): Promise<string> {
  try {
    return await Bun.$`git ${args}`.cwd(root).quiet().text();
  } catch {
    throw new Error(
      `git ${args.join(' ')} failed; fetch the base ref first (git fetch origin)`,
    );
  }
}

const treeAt = async (ref: string, dir: string) =>
  parseLsTree(await git(['ls-tree', '-r', ref, '--', dir]), dir);

export const readSanctionedBaselines = async (): Promise<
  readonly SanctionedBaseline[]
> => {
  const file = Bun.file(resolve(root, baselinesPath));
  if (!(await file.exists())) return [];
  const parsed = (await file.json()) as { baselines?: unknown };
  if (!Array.isArray(parsed.baselines)) return [];
  return parsed.baselines.filter(
    (entry): entry is SanctionedBaseline =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as SanctionedBaseline).tag === 'string' &&
      typeof (entry as SanctionedBaseline).cutoff === 'string' &&
      typeof (entry as SanctionedBaseline).supersededHash === 'string' &&
      typeof (entry as SanctionedBaseline).adr === 'string',
  );
};

export async function runMigrationCheck(
  baseRef = parseBaseRef(process.argv),
  today = utcToday(),
  dir: string = migrationsDir,
): Promise<MigrationCheckReport> {
  const mergeBase = (await git(['merge-base', 'HEAD', baseRef])).trim();
  const baseFiles = await treeAt(mergeBase, dir);
  const headFiles = await treeAt('HEAD', dir);
  const headLinks = await Promise.all(
    readMigrations(headFiles, dir).migrations.map(async ({ tag, snapshot }) =>
      parseSnapshotLink(tag, await git(['cat-file', '-p', snapshot])),
    ),
  );
  const baselines = await readSanctionedBaselines();
  const result = evaluateMigrations({
    baseFiles,
    headFiles,
    headLinks,
    baselines,
    restamps: await readSanctionedRestamps(),
    words: await readGeneratedNameWords(),
    today,
    dir,
  });
  const shared = new Set(
    readMigrations(baseFiles, dir).migrations.map(({ tag }) => tag),
  );
  const baselineTags = new Set(baselines.map(({ tag }) => tag));
  const rewrites = await Promise.all(
    readMigrations(headFiles, dir)
      .migrations.filter(
        ({ tag }) => !shared.has(tag) && !baselineTags.has(tag),
      )
      .map(async ({ tag, sql }) =>
        findRewriteProblems({
          tag,
          sql: await git(['cat-file', '-p', sql]),
          proven: (await namedByIntegrationTests(tag)).length > 0,
        }),
      ),
  );
  const problems = [...result.problems, ...rewrites.flat()];
  return {
    ok: problems.length === 0,
    sanctioned: result.sanctioned,
    baseRef,
    baseCount: result.baseCount,
    headCount: result.headCount,
    problems,
  };
}

/** The restamps a parsed `policy/migration-restamps.json` holds; malformed entries excuse nothing. */
export const parseSanctionedRestamps = (
  parsed: unknown,
): readonly SanctionedRestamp[] => {
  const restamps = (parsed as { restamps?: unknown } | null)?.restamps;
  if (!Array.isArray(restamps)) return [];
  return restamps.filter(
    (entry): entry is SanctionedRestamp =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as SanctionedRestamp).from === 'string' &&
      typeof (entry as SanctionedRestamp).to === 'string' &&
      typeof (entry as SanctionedRestamp).adr === 'string',
  );
};

const readSanctionedRestamps = async (): Promise<
  readonly SanctionedRestamp[]
> => {
  const file = Bun.file(resolve(root, restampsPath));
  return (await file.exists())
    ? parseSanctionedRestamps(await file.json())
    : [];
};

/** A seeded proof names the migration it applies (ISSUE-788). */
const namedByIntegrationTests = async (tag: string) =>
  (
    await Bun.$`git grep -l -F ${tag} HEAD -- ${'*.integration.ts'}`
      .cwd(root)
      .quiet()
      .nothrow()
      .text()
  )
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((file) => file.replace(/^HEAD:/, ''));

if (import.meta.main) {
  try {
    let ok = true;
    for (const dir of migrationFolders) {
      const report = await runMigrationCheck(undefined, undefined, dir);
      process.stdout.write(`${dir}\n`);
      process.stdout.write(
        formatMigrationCheckReport(report, process.argv.includes('--json')),
      );
      ok &&= report.ok;
    }
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'Migration check failed'}\n`,
    );
    process.exitCode = 1;
  }
}
