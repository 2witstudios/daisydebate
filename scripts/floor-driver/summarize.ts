import { readFileSync } from 'node:fs';
import { SUMMARY_HEADING, summaryRow } from './report';

/** `bun scripts/floor-driver/summarize.ts <report.json>…`: one Markdown table. */
const rows = Bun.argv
  .slice(2)
  .map((path) =>
    summaryRow(
      JSON.parse(readFileSync(path, 'utf8')) as Parameters<
        typeof summaryRow
      >[0],
    ),
  );
process.stdout.write(`${SUMMARY_HEADING}\n${rows.join('\n')}\n`);
