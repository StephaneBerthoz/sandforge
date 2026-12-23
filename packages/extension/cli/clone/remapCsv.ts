/** The table of the ids a clone gave, kept as a CSV file (`--remap-csv`). */

import { writeFileSync } from 'node:fs';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';

/** A cell, quoted: an id needs no quote, but anything else a source returned could. */
const cell = (value: string): string => `"${value.replace(/"/g, '""')}"`;

/**
 * Write the source and target ids of `remapTable` to `path`, only where no
 * file is. A dry run gives no id: it writes none, as the file it left empty
 * was then refused to the run it was for.
 *
 * @returns Why the file could not be written, or nothing.
 */
export function keepRemapCsv(
  path: string,
  remapTable: Readonly<Record<string, string>>,
  dryRun: boolean,
  say: (line: string) => void,
): string | undefined {
  if (dryRun) {
    say(`remap-csv: a dry run gives no id, so ${path} was not written: the run writes it`);
    return undefined;
  }
  const rows = Object.entries(remapTable);
  const lines = [
    'sourceId,targetId',
    ...rows.map(([source, target]) => `${cell(source)},${cell(target)}`),
  ];
  try {
    writeFileSync(path, lines.join('\n') + '\n', { encoding: 'utf8', flag: 'wx' });
    say(`remap-csv: wrote ${rows.length} mappings to ${path}`);
    return undefined;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException | undefined)?.code === 'EEXIST'
      ? `--remap-csv refuses to overwrite existing file: "${path}"`
      : `--remap-csv ${path} could not be written: ${extractErrorMessage(err)}`;
  }
}
