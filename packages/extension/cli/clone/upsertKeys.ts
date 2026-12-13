/**
 * The external ids `--upsert` may match the target's records by, as a clone
 * names them before it writes: each object's, the key taken as read as well
 * as one the run writes neutralized. Only those that hold an email address or
 * a phone number were named: a run that upserted by another key said nothing
 * of it, in its lines or its journal, and its records were read as created
 * or updated with no word of what matched them.
 *
 * In a module of its own so that the clone only calls it.
 */
import type { ForgeContactPointKind } from '@sandforge/shared';
import { contactPointOf } from '../../src/core/precheck/PIIDetector.js';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';

/** A field as the source describes it, what the keys are read from. */
export interface UpsertKeyField {
  name: string;
  type: string;
  externalId?: boolean;
  createable?: boolean;
}

/** An external id `--upsert` may match the target's records by. */
export interface UpsertKey {
  objectApiName: string;
  field: string;
  /** The contact point it holds, which the run writes neutralized unless `--keep-contact-points`. */
  kind?: ForgeContactPointKind;
}

/** A key that holds an email address or a phone number: what `neutralizedUpsertKeys` gives a CI job. */
export interface NeutralizedUpsertKey {
  objectApiName: string;
  field: string;
  kind: ForgeContactPointKind;
}

/** The keys of the objects a run writes, and the objects whose fields could not be read. */
export interface UpsertKeys {
  keys: UpsertKey[];
  /** An object whose fields could not be read, with why: its keys are not known, not none. */
  unread: Array<{ objectApiName: string; reason: string }>;
}

/** The fields of one object as the source described them, or why it would not. */
type ObjectFields =
  | { objectApiName: string; fields: readonly UpsertKeyField[] }
  | { objectApiName: string; reason: string };

/**
 * The external ids `--upsert` may match the target's records by: of each
 * object the run writes, in its order, the createable external ids the source
 * describes, the fields the writer picks its key among, in the order it tries
 * them (the alphabet's); those that hold an email address or a phone number
 * with their kind.
 *
 * @param fieldsOf - An object's fields, as the source describes them.
 */
export async function upsertKeysOf(
  objects: readonly string[],
  fieldsOf: (objectApiName: string) => Promise<readonly UpsertKeyField[]>,
): Promise<UpsertKeys> {
  const read = await Promise.all(
    objects.map(async (objectApiName): Promise<ObjectFields> => {
      try {
        return { objectApiName, fields: await fieldsOf(objectApiName) };
      } catch (err: unknown) {
        return { objectApiName, reason: extractErrorMessage(err) };
      }
    }),
  );
  const keys: UpsertKey[] = [];
  const unread: UpsertKeys['unread'] = [];
  for (const each of read) {
    if ('reason' in each) {
      unread.push({ objectApiName: each.objectApiName, reason: each.reason });
      continue;
    }
    const named = each.fields
      .filter((field) => field.externalId === true && field.createable !== false)
      .map((field) => field.name)
      .sort((a, b) => a.localeCompare(b));
    for (const name of named) {
      const field = each.fields.find((one) => one.name === name);
      const kind = contactPointOf(name, String(field?.type ?? '').toLowerCase());
      keys.push({ objectApiName: each.objectApiName, field: name, ...(kind ? { kind } : {}) });
    }
  }
  return { keys, unread };
}

/**
 * Of the keys, those that hold an email address or a phone number, which the
 * run writes neutralized unless `--keep-contact-points`.
 */
export function neutralizedUpsertKeys(keys: UpsertKeys): NeutralizedUpsertKey[] {
  return keys.keys.flatMap(({ objectApiName, field, kind }) =>
    kind ? [{ objectApiName, field, kind }] : [],
  );
}

/**
 * What a run that upserts is told before it writes: each external id it may
 * match the target's records by, object and field, those written neutralized
 * marked, and what an upsert by one of those misses — the key it writes is not
 * the address the target's own copy holds, so that copy is not matched, and
 * the run creates a record beside it; a copy an earlier neutralized run wrote
 * is matched, the key written the same from one run to the next. Nothing for
 * a run that does not upsert, or writes no object with an external id.
 *
 * @param keepContactPoints - `--keep-contact-points`: every key written as read.
 */
export function upsertKeyLines(
  keys: UpsertKeys | undefined,
  target: string,
  keepContactPoints: boolean,
): string[] {
  if (keys === undefined || (keys.keys.length === 0 && keys.unread.length === 0)) return [];
  const neutralized = keepContactPoints ? [] : neutralizedUpsertKeys(keys);
  return [
    `upsert keys: --upsert matches the records of ${target} by these external ids, of each ` +
      'object one every row of a page holds a value of, each value once; a page none fits is ' +
      'inserted',
    ...keys.keys.map(({ objectApiName, field, kind }) =>
      kind && !keepContactPoints
        ? `  ${objectApiName}.${field} (${kind}, written neutralized)`
        : `  ${objectApiName}.${field}`,
    ),
    ...keys.unread.map(
      ({ objectApiName, reason }) =>
        `  ${objectApiName}: its fields could not be read (${reason}), so the keys it may be ` +
        'matched by are not named',
    ),
    ...(neutralized.length > 0
      ? [
          '  a key written neutralized (emails under .invalid, phone numbers in a fictional ' +
            `range) matches no record of ${target} holding the real address or number, and the ` +
            'run creates another beside it; one an earlier run wrote neutralized is matched. ' +
            '--keep-contact-points matches the real ones',
        ]
      : []),
  ];
}

/**
 * How the rows an upsert matches go in, as the dry run's line of each object
 * says it beside the key.
 */
const INSERTED_OR_UPDATED = '(inserted, or updated where the target holds the value)';

/**
 * The summary's line of the rows a dry run counts it would write: of a clone
 * that upserts, inserted or written over through their external id, which a
 * dry run cannot tell apart, asking the target nothing of the values. It said
 * "would be inserted" of rows the run then updated. The count is the same,
 * `wouldInsertCount` in the JSON.
 */
export function wouldBeWrittenLine(count: number, upserts: boolean): string {
  const written = upserts ? `would be upserted ${INSERTED_OR_UPDATED}` : 'would be inserted';
  return `${written}: ${count} (dry run, nothing written)`;
}
