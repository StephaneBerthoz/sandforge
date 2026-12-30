import type { ForgeConfig, ForgeOwnersChoice } from '../types/forge.types.js';

/** What of a clone says how its rows are read. */
export interface ForgeNamesRun {
  /** It clones records and what they reach (`isRecordScoped`). */
  fromRecords: boolean;
  /** It clones the whole org. */
  wholeOrg: boolean;
  /** It copies the files of its records. */
  files: boolean;
  /** The objects it writes. */
  objects: readonly string[];
}

/**
 * Whether a clone that anonymizes everything looks in its texts for the names
 * of whole tables, those of records it does not copy among them, told before
 * it reads a row (`NamesInTexts.wholeTables` says it once it has).
 *
 * One that writes each object as it reads it reads the names ahead, in every
 * row of a table no filter narrows, or of one held to a number of records.
 * One that reads all its rows before it writes the first holds the names of
 * those alone: a clone of records, and one of tables that copies files or
 * emails. A sample's names are those of the records it draws, but for the
 * objects asked whole.
 */
export function readsNamesOfWholeTables(
  { fromRecords, wholeOrg, files, objects }: ForgeNamesRun,
  config: Pick<ForgeConfig, 'maxRecordsPerObject' | 'objectSoqlFilters' | 'sample'>,
): boolean {
  if (fromRecords) return false;
  if (wholeOrg) {
    const { sample } = config;
    return sample === undefined || (sample.whole ?? []).some((object) => objects.includes(object));
  }
  if (files || objects.includes('EmailMessage')) return false;
  const capped = (config.maxRecordsPerObject ?? 0) >= 1;
  return objects.some((object) => capped || !config.objectSoqlFilters?.[object]);
}

/**
 * Whether a clone keeps the owners by name, and so leaves the names of users
 * in its texts, told before it starts: the owners it is given
 * (`ForgeConfig.owners`), or those it takes when given none — the target's
 * same users for whole tables, the user who runs it for records.
 */
export function keepsOwnersByName(
  { fromRecords }: Pick<ForgeNamesRun, 'fromRecords'>,
  owners: ForgeOwnersChoice = fromRecords ? 'me' : 'same',
): boolean {
  return owners === 'same';
}
