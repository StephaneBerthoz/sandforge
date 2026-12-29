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
 * inserted, and the dry run says so. Of a run that anonymizes, a personal key
 * comes after every other, and none is a field the user has cut where a value
 * is longer than the target takes: the read said one of those, and the write
 * then went by another.
 *
 * Read page by page, a run judges the key on every row of the table before
 * its first page (`keysOfTheTable`), and its simulation as it does: judged on
 * each page alone, a dry run said "2 would be upserted on Key__c" of a table
 * whose key was empty on a row of its second page, or held the same value on
 * two pages, and its run inserted both rows, the target's record doubled.
 * Only the rows of the pages that have a key are said upserted.
 */

import { fieldsAnonymizedOn, type ForgeRunAnonymization } from './ForgeAnonymizer.js';
import type { FieldInfo } from './ForgeExecutor.js';
import type { TableUpsertKeys } from './stages/BatchWriter.js';
import { mappedUnder, valueSent, writtenUnder } from './stages/mappedNames.js';
import { upsertKeyNames, upsertKeyOfRows, type UpsertCandidate } from './uniquePersonalFields.js';

/** A field as the source describes it, what a key is picked by at the read. */
type DescribedField = UpsertCandidate &
  Pick<FieldInfo, 'unique' | 'compoundFieldName'> & { readonly queryable?: boolean };

const NONE: ReadonlySet<string> = new Set();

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
 * @param run.personal - The fields it anonymizes: one goes as read, a key, when no other matches the rows.
 * @param run.cut - The fields it cuts to the target's length: a personal one is no key.
 * @param run.lengths - The most characters each field takes in the target: one with a longer value, cut, is no key.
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
    personal?: ReadonlySet<string>;
    cut?: ReadonlySet<string>;
    lengths?: ReadonlyMap<string, number>;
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
  const candidates = fields.filter(
    (f) =>
      f.externalId === true &&
      f.createable !== false &&
      creatable.has(f.name) &&
      writtenUnder(f.name, mapped, choices).length > 0,
  );
  /** Per key, the fields whose values the rows go with under its name. */
  const from = new Map(candidates.map((f) => [f.name, writtenUnder(f.name, mapped, choices)]));
  const sent =
    mapped.size === 0
      ? rows
      : rows.map((row) =>
          Object.fromEntries([...from].map(([name, under]) => [name, valueSent(row, under)])),
        );
  const { personal = NONE, cut = NONE, lengths } = run;
  /** Whether a value written under `name` is anonymized, that of `asRead` going as read. */
  const anonymized = (name: string, asRead?: string): boolean =>
    from.get(name)?.some((field) => field !== asRead && personal.has(field)) === true;
  // Before it anonymizes, a run picks a personal key when no other matches
  // the rows, and writes it as read (`KeysAsRead`).
  if (personal.size > 0) {
    const before = candidates.filter(({ name }) => !choices.renamed[name] && !cut.has(name));
    const { key } = upsertKeyOfRows(upsertKeyNames(before, personal), sent, table);
    if (key !== undefined && personal.has(key)) return anonymized(key, key) ? undefined : key;
  }
  // Otherwise the writer picks it among those that go as read, neither anonymized nor cut.
  const isCut = (name: string): boolean => {
    const most = cut.has(name) ? lengths?.get(name) : undefined;
    return (
      most !== undefined &&
      sent.some((row) => typeof row[name] === 'string' && row[name].length > most)
    );
  };
  const asRead = candidates.filter(({ name }) => !anonymized(name) && !isCut(name));
  return upsertKeyOfRows(upsertKeyNames(asRead), sent, table).key;
}

/**
 * What a dry run says, at their read, the rows of `objectApiName` it counts
 * would be: upserted on the key the writer would match every row the run
 * read of the object by — those read before them with them, as the write
 * picks its key on all of them —, or inserted.
 *
 * The target is described for the key, as the write describes it: a key it
 * does not let the run set is none, nor one the run cuts to its length. When
 * it cannot be, the key is told by the source alone, as the writer then does.
 *
 * @param run - The run: whether it upserts (`config.upsertMode`), the fields
 *   it renames, leaves out, anonymizes and cuts, and the rows it read so far
 *   (`preread`).
 * @param writer - What writes the run: one with no upsert inserts.
 * @param rows - The rows just read, when none were read before.
 * @param table - Of an object read page by page, its keys judged on the whole table.
 */
export async function wouldBeWrittenAtTheRead(
  run: {
    targetOrgId: string;
    /** What anonymizes the rows; null, they go as read. */
    anonymize: object | null;
    config: {
      upsertMode: 'auto' | 'off';
      fieldMappings: Readonly<Record<string, Readonly<Record<string, string>>>>;
      fieldExclusions: Readonly<Record<string, readonly string[]>>;
      anonymization?: Pick<ForgeRunAnonymization, 'fields' | 'shown' | 'personalFieldsOf'>;
      decisions: { truncatedFieldsOf(objectApiName: string): ReadonlySet<string> };
    };
    preread: ReadonlyMap<string, { records: ReadonlyArray<Record<string, unknown>> }>;
  },
  writer: {
    upsertRecords?: unknown;
    describeFields(
      orgId: string,
      objectApiName: string,
    ): Promise<ReadonlyArray<Pick<FieldInfo, 'name' | 'createable' | 'length'>>>;
  },
  objectApiName: string,
  fields: readonly DescribedField[],
  creatable: ReadonlySet<string>,
  rows: ReadonlyArray<Record<string, unknown>>,
  table?: Pick<TableUpsertKeys, 'unique' | 'sent'>,
): Promise<string> {
  const { config } = run;
  const upserts = config.upsertMode === 'auto' && writer.upsertRecords !== undefined;
  if (!upserts || !fields.some((field) => field.externalId === true)) return wouldBeWritten([]);
  const target = await writer.describeFields(run.targetOrgId, objectApiName).catch(() => undefined);
  const settable = target?.filter((field) => field.createable && creatable.has(field.name));
  const anonymization = run.anonymize ? config.anonymization : undefined;
  const key = upsertKeyAtTheRead(
    {
      upserts,
      renamed: config.fieldMappings[objectApiName],
      excluded: config.fieldExclusions[objectApiName],
      // Those the write anonymizes, a personal one no node named among them.
      personal: new Set(anonymization && fieldsAnonymizedOn(anonymization, objectApiName, fields)),
      cut: config.decisions.truncatedFieldsOf(objectApiName),
      lengths: new Map(target?.map(({ name, length }) => [name, length || Infinity])),
    },
    fields,
    settable ? new Set(settable.map(({ name }) => name)) : creatable,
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
