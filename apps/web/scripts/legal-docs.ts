import { legalMarkdown, legalRenderings } from '../src/features/legal/markdown';

/**
 * Writes docs/legal/*.md from the served documents (LAUNCH-6.5). Run by hand
 * after changing the served text: `bun run apps/web/scripts/legal-docs.ts`.
 */
for (const { file, source, document } of legalRenderings) {
  const target = new URL(`../../../docs/legal/${file}`, import.meta.url);
  await Bun.write(target, legalMarkdown(document, source));
  console.log(`wrote docs/legal/${file}`);
}
