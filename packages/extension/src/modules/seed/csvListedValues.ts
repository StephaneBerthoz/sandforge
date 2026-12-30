/**
 * The values a CSV import writes in a restricted picklist, spelled as the
 * target's list has them. A file may say `east` where the list says `East`:
 * it is the same word, and a copy from another org, Forge, Sync and a frozen
 * load write it as the list does (`listedSpelling.ts`). The check before the
 * import takes it for a value of the list, so the import writes it as one.
 *
 * A value of a picklist that takes others goes as the file holds it.
 */

import type { CsvColumnMapping } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { spellAsListed } from '../../core/common/listedSpelling.js';
import { targetWriteFieldsOf } from '../sync/targetWriteFields.js';

/** The field types that list their values. */
export const PICKLIST_TYPES: ReadonlySet<string> = new Set(['picklist', 'multipicklist']);

/** The target's describe of the object an import goes to, as jsforce answers it. */
type Described = Pick<Parameters<typeof targetWriteFieldsOf>[0], 'fields'>;

/** A describe asked at most once, whoever needs it first, and how many times it was sent. */
export interface DescribedOnce<T> {
  read(): Promise<T>;
  /** 1 once it was asked, 0 before: what the import's requests count. */
  sent(): number;
}

/** See {@link DescribedOnce}. */
export function describedOnce<T>(describe: () => Promise<T>): DescribedOnce<T> {
  let asked: Promise<T> | undefined;
  return {
    read: () => (asked ??= describe()),
    sent: () => (asked ? 1 : 0),
  };
}

/**
 * What writes the rows' picklist values as the target's lists spell them, in
 * place. The describe is read only when a column goes to a picklist; one that
 * fails leaves the values as the file holds them, and the org says of each
 * whether it takes it.
 *
 * @param matchField - The external ID an upsert matches on, left as the file holds it.
 */
export async function readCsvListedValues(input: {
  columnMappings: readonly Pick<CsvColumnMapping, 'sfFieldApiName' | 'sfFieldType'>[];
  describe: () => Promise<Described>;
  matchField?: string;
  log?: (message: string) => void;
}): Promise<(rows: readonly Record<string, unknown>[]) => void> {
  const asWritten = (): void => undefined;
  const toPicklists = input.columnMappings.filter(
    (mapping) => mapping.sfFieldApiName && PICKLIST_TYPES.has(mapping.sfFieldType.toLowerCase()),
  );
  if (toPicklists.length === 0) return asWritten;
  let lists: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  try {
    lists = targetWriteFieldsOf(await input.describe()).listedValues;
  } catch (err: unknown) {
    input.log?.(
      `[WARN] seed:csv:execute: the picklist values of the target could not be read ` +
        `(${extractErrorMessage(err)}): the rows go in with those of the file`,
    );
  }
  const known = lists;
  if (!known) return asWritten;
  return (rows) => spellAsListed(rows, known, input.matchField ? [input.matchField] : []);
}
