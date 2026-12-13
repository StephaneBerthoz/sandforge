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
 * target lets the run set under their own name, in the order of their names,
 * the first whose value every row holds, none of them twice
 * (`upsertKeyOfRows`). A read says it of the rows it brings, before they are
 * cleaned; the write stage of the simulation of the key it chose on the rows
 * as sent. No key, every row is inserted, and the dry run says so.
 */

import { upsertKeyOfRows, type UpsertCandidate } from './uniquePersonalFields.js';

/** How the rows an upsert matches go in: said beside the key. */
export const INSERTED_OR_UPDATED = '(inserted, or updated where the target holds the value)';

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
 * row, none of them twice.
 *
 * @param run.upserts - Whether the run upserts, and has a writer that does.
 * @param run.renamed - The fields the run writes under another name: none is a key.
 * @param fields - The object's fields as described.
 * @param creatable - The fields the run may set.
 * @param rows - The rows read.
 */
export function upsertKeyAtTheRead(
  run: { upserts: boolean; renamed?: Readonly<Record<string, string>> },
  fields: readonly UpsertCandidate[],
  creatable: ReadonlySet<string>,
  rows: ReadonlyArray<Record<string, unknown>>,
): string | undefined {
  if (!run.upserts || rows.length === 0) return undefined;
  const candidates = fields
    .filter(
      (f) =>
        f.externalId === true &&
        f.createable !== false &&
        creatable.has(f.name) &&
        run.renamed?.[f.name] === undefined,
    )
    .map((f) => f.name)
    .sort((a, b) => a.localeCompare(b));
  return upsertKeyOfRows(candidates, rows).key;
}

/**
 * What a dry run says, at their read, the rows of `objectApiName` it counts
 * would be: upserted on the key the writer would match every row the run
 * read of the object by — those read before them with them, as the write
 * picks its key on all of them —, or inserted.
 *
 * @param run - The run: whether it upserts (`config.upsertMode`), the fields
 *   it renames, and the rows it read so far (`preread`).
 * @param writer - What writes the run: one with no upsert inserts.
 * @param rows - The rows just read, when none were read before.
 */
export function wouldBeWrittenAtTheRead(
  run: {
    config: {
      upsertMode: 'auto' | 'off';
      fieldMappings: Readonly<Record<string, Readonly<Record<string, string>>>>;
    };
    preread: ReadonlyMap<string, { records: ReadonlyArray<Record<string, unknown>> }>;
  },
  writer: { upsertRecords?: unknown },
  objectApiName: string,
  fields: readonly UpsertCandidate[],
  creatable: ReadonlySet<string>,
  rows: ReadonlyArray<Record<string, unknown>>,
): string {
  const renamed = run.config.fieldMappings[objectApiName];
  const key = upsertKeyAtTheRead(
    {
      upserts: run.config.upsertMode === 'auto' && writer.upsertRecords !== undefined,
      ...(renamed ? { renamed } : {}),
    },
    fields,
    creatable,
    run.preread.get(objectApiName)?.records ?? rows,
  );
  return wouldBeWritten(key);
}
