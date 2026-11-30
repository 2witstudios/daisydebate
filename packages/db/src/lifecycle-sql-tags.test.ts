import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { assert, setupRitewayBun, test } from 'riteway/bun';

setupRitewayBun();

const root = join(import.meta.dir, '..');
const sources = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(directory, entry.name))
      : entry.name.endsWith('.ts')
        ? [join(directory, entry.name)]
        : [],
  );

/**
 * `listedWord` is a Drizzle fragment; a native Bun query binds it as a parameter and fails.
 * A file that never names `listedWord` cannot hold the call this looks for, so it is not
 * parsed, and a parsed file skips JSDoc and parent links: parsing all of packages/db with
 * them took over 5 s on a loaded CI runner (ISSUE-1567).
 */
const nativeTagsWithFragments = (file: string, text: string) => {
  if (!text.includes('listedWord')) return [];
  const source = ts.createSourceFile(
    file,
    text,
    {
      languageVersion: ts.ScriptTarget.Latest,
      jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
    },
    false,
  );
  const drizzleSql = source.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === 'drizzle-orm' &&
      statement.importClause?.namedBindings !== undefined &&
      ts.isNamedImports(statement.importClause.namedBindings) &&
      statement.importClause.namedBindings.elements.some(
        (element) => element.name.text === 'sql',
      ),
  );
  const found: string[] = [];
  /** `shadowed`: the parameter names of every function enclosing `node`. */
  const visit = (node: ts.Node, shadowed: ReadonlySet<string>) => {
    if (ts.isTaggedTemplateExpression(node)) {
      let fragment = false;
      const find = (inner: ts.Node) => {
        if (
          ts.isCallExpression(inner) &&
          ts.isIdentifier(inner.expression) &&
          /^listedWords?$/.test(inner.expression.text)
        )
          fragment = true;
        else if (!ts.isTaggedTemplateExpression(inner))
          ts.forEachChild(inner, find);
      };
      ts.forEachChild(node.template, find);
      const tag = node.tag.getText(source);
      if (fragment && (tag !== 'sql' || !drizzleSql || shadowed.has(tag)))
        found.push(
          `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`,
        );
    }
    const inner = ts.isFunctionLike(node)
      ? new Set([
          ...shadowed,
          ...node.parameters.map((parameter) =>
            parameter.name.getText(source),
          ),
        ])
      : shadowed;
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(source, new Set());
  return found;
};

test('a native Bun query takes listedValue, never a Drizzle fragment', () => {
  assert({
    given:
      'every packages/db source and a fixture that binds a fragment natively',
    should: 'find only the fixture',
    actual: [
      ...sources(join(root, 'src')).flatMap((file) =>
        nativeTagsWithFragments(
          relative(root, file),
          readFileSync(file, 'utf8'),
        ),
      ),
      ...nativeTagsWithFragments(
        'fixture.ts',
        "import { sql } from 'drizzle-orm';\nexport const f = (sql: SQL) => sql`select ${listedWord(list, 'a')}`;",
      ),
    ],
    expected: ['fixture.ts:2'],
  });
});
