/**
 * What the dry run of a clone that upserts says of the rows it would write.
 *
 * An upsert matches each row by an external id: the target creates a record
 * for a value it holds no record under, and writes over the one it holds.
 * The dry run asks the target nothing of those values, so it cannot tell the
 * two apart; it said "would be inserted" of them all. Run for real against a
 * target that held one of the contacts under its key, the dry run said
 * "Contact: 1 more record(s) would be inserted", and the run "0 succeeded, 1
 * updated through their external id". It now names the key, and says both
 * ways a row may go in.
 *
 * The key is the one the writer would match by: of the external ids the
 * target lets the run set, the text ones first, then the numbers, each in the
 * order of their names (`upsertKeyNames`), the first under which every row
 * goes with a value, none of them twice (`upsertKeyOfRows`). A read says it of
 * the rows it brings, before they are cleaned; the write stage of the
 * simulation of the key it chose on the rows as sent. No key, every row is
 * inserted, and the dry run says so.
 *
 * Read page by page, a run judges the key on every row of the table before
 * its first page (`keysOfTheTable`), and its simulation as it does: judged on
 * each page alone, a dry run said "2 would be upserted on Key__c" of a table
 * whose key was empty on a row of its second page, or held the same value on
 * two pages, and its run inserted both rows, the target's record doubled.
 * Only the rows of the pages that have a key are said upserted.
 */

import type { TableUpsertKeys } from './stages/BatchWriter.js';
import { mappedUnder, valueSent, writtenUnder } from './stages/mappedNames.js';
import { upsertKeyNames, upsertKeyOfRows, type UpsertCandidate } from './uniquePersonalFields.js';

/** A field as the source describes it, what a key is picked by at the read. */
type DescribedField = UpsertCandidate & { readonly queryable?: boolean };

/** How the rows an upsert matches go in: said beside the key. */
export const INSERTED_OR_UPDATED = '(inserted, or updated where the target holds the value)';

/**
 * What a run says, on the line of an object, of the rows an upsert wrote over
 * records the target held. A field empty in the source is not sent, so as not
 * to erase what someone typed in the target; one only an insert sets cannot
 * be. Counted as updated and nothing more, a record read as made equal to the
 * source's.
 */
export function updatedNote(rows: number): string {
  if (rows === 0) return '';
  return (
    `, ${rows} updated through their external id (a field empty in the source, ` +
    "or that only an insert sets, keeps the target's value)"
  );
}

/**
 * What a dry run says the rows it counts would be: upserted on the keys the
 * writer would match them by, or inserted when it would match them by none.
 *
 * @param keys - The key, or the keys of the pages of an object read page by
 *   page, which may each pick their own; none when the rows are inserted.
 */
export function wouldBeWritten(keys: string | Iterable<string> | undefined): string {
  const named = [...new Set(typeof keys === 'string' ? [keys] : (keys ?? []))];
  if (named.length === 0) return 'would be inserted';
  return `would be upserted on ${named.join(' or ')} ${INSERTED_OR_UPDATED}`;
}

/**
 * The key the writer would upsert `rows` by, as their read can tell it: none
 * when the run does not upsert, or when no external id holds a value on every
 * row, none of them twice. Judged on the values the rows go with under its
 * name, another field's where `--map` writes one there: of two keys swapped,
 * the line said every row inserted, and the run matched by one and wrote over
 * what it held.
 *
 * @param run.upserts - Whether the run upserts, and has a writer that does.
 * @param run.renamed - The fields the run writes under another name, by the source's.
 * @param run.excluded - The fields the run leaves out.
 * @param fields - The object's fields as described.
 * @param creatable - The fields the run may set.
 * @param rows - The rows read.
 * @param table - Of an object read page by page, the keys judged on every
 *   row of its table, and the values its pages sent.
 */
export function upsertKeyAtTheRead(
  run: {
    upserts: boolean;
    renamed?: Readonly<Record<string, string>>;
    excluded?: readonly string[];
  },
  fields: readonly DescribedField[],
  creatable: ReadonlySet<string>,
  rows: ReadonlyArray<Record<string, unknown>>,
  table?: Pick<TableUpsertKeys, 'unique' | 'sent'>,
): string | undefined {
  if (!run.upserts || rows.length === 0) return undefined;
  const choices = { excluded: new Set(run.excluded), renamed: run.renamed ?? {} };
  const read = new Set(fields.filter((f) => f.queryable !== false).map((f) => f.name));
  const mapped = mappedUnder(read, choices);
  const candidates = upsertKeyNames(
    fields.filter(
      (f) =>
        f.externalId === true &&
        f.createable !== false &&
        creatable.has(f.name) &&
        writtenUnder(f.name, mapped, choices).length > 0,
    ),
  );
  /** Per key, the fields whose values the rows go with under its name. */
  const from = candidates.map((name) => [name, writtenUnder(name, mapped, choices)] as const);
  const sent =
    mapped.size === 0
      ? rows
      : rows.map((row) =>
          Object.fromEntries(from.map(([name, under]) => [name, valueSent(row, under)])),
        );
  return upsertKeyOfRows(candidates, sent, table).key;
}

/**
 * What a dry run says, at their read, the rows of `objectApiName` it counts
 * would be: upserted on the key the writer would match every row the run
 * read of the object by — those read before them with them, as the write
 * picks its key on all of them —, or inserted.
 *
 * @param run - The run: whether it upserts (`config.upsertMode`), the fields
 *   it renames and leaves out, and the rows it read so far (`preread`).
 * @param writer - What writes the run: one with no upsert inserts.
 * @param rows - The rows just read, when none were read before.
 * @param table - Of an object read page by page, its keys judged on the whole table.
 */
export function wouldBeWrittenAtTheRead(
  run: {
    config: {
      upsertMode: 'auto' | 'off';
      fieldMappings: Readonly<Record<string, Readonly<Record<string, string>>>>;
      fieldExclusions: Readonly<Record<string, readonly string[]>>;
    };
    preread: ReadonlyMap<string, { records: ReadonlyArray<Record<string, unknown>> }>;
  },
  writer: { upsertRecords?: unknown },
  objectApiName: string,
  fields: readonly DescribedField[],
  creatable: ReadonlySet<string>,
  rows: ReadonlyArray<Record<string, unknown>>,
  table?: Pick<TableUpsertKeys, 'unique' | 'sent'>,
): string {
  const renamed = run.config.fieldMappings[objectApiName];
  const excluded = run.config.fieldExclusions[objectApiName];
  const key = upsertKeyAtTheRead(
    {
      upserts: run.config.upsertMode === 'auto' && writer.upsertRecords !== undefined,
      ...(renamed ? { renamed } : {}),
      ...(excluded ? { excluded } : {}),
    },
    fields,
    creatable,
    run.preread.get(objectApiName)?.records ?? rows,
    table,
  );
  return wouldBeWritten(key);
}

/**
 * What a dry run says of the `rows` of an object read page by page it counts:
 * those of the pages it would upsert, by key, upserted on it, the others
 * inserted.
 *
 * @param upserted - Per key, the rows of the pages it would match.
 */
export function wouldBeWrittenRows(rows: number, upserted: ReadonlyMap<string, number>): string {
  const matched = [...upserted].filter(([, count]) => count > 0);
  const byKey = matched.reduce((sum, [, count]) => sum + count, 0);
  if (byKey === 0) return `${rows} would be inserted`;
  const said = `${byKey} ${wouldBeWritten(matched.map(([key]) => key))}`;
  return byKey >= rows ? said : `${said}, ${rows - byKey} would be inserted`;
}
