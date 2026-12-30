/**
 * The fields a delta run writes that its last whole read did not: one deployed
 * to the target since, or one the user was given to read in the source or to
 * edit in the target. Neither moves the stamp of a record, so a delta read
 * writes them for the records the source changes from then on, and for none of
 * the others: each run said success over a target short of them.
 *
 * A watermark keeps the fields its object was last read whole with. A run
 * counts the records its read passes over that hold a value in the ones that
 * came since, and says it, until a run reads the object whole.
 */

import type { SyncDeltaOutcome, SyncFieldsSince, SyncObjectConfig } from '@sandforge/shared';
import { MOVES_ITS_SOURCE, sentFromSource } from './FieldMapping.js';
import { assertSoqlDateTime } from './SyncDelta.js';
import { assertSoqlIdentifier, assertSoqlWhere } from '../../core/common/soqlValidator.js';

/** A field of the source's describe, as far as a count under it goes. */
export interface SourceField {
  name: string;
  type?: string;
  filterable?: boolean;
}

type Written = Pick<SyncObjectConfig, 'fieldMappings' | 'excludedFields'>;

/**
 * The fields of the target a run writes with a value of the source, sorted.
 *
 * @param source - The fields the user reads in the source.
 * @param writable - Those they may write in the target.
 * @param masked - The encrypted fields the user reads masked, which are left out.
 */
export function fieldsSent(
  object: Written,
  source: readonly SourceField[],
  writable: Iterable<string>,
  masked: readonly string[] = [],
): string[] {
  const read = new Set(source.map((field) => field.name.toLowerCase()));
  for (const name of masked) read.delete(name.toLowerCase());
  return [...writable].filter(sentFromSource(object, read)).sort();
}

/** The source field whose value a run writes in `target`. */
function sourceOf(object: Written, target: string): string {
  const key = target.toLowerCase();
  const mapping = object.fieldMappings.find(
    (m) => MOVES_ITS_SOURCE.has(m.type) && m.targetField.toLowerCase() === key,
  );
  return mapping?.sourceField ?? target;
}

/** The records a delta read from `changedSince` passes over that hold a value in one of `fields`. */
function passedOverWith(
  fields: readonly SourceField[],
  changedSince: string,
  where: string | undefined,
): string {
  const held = fields.map(({ name, type }) =>
    type === 'boolean'
      ? `${assertSoqlIdentifier(name)} = true`
      : `${assertSoqlIdentifier(name)} != null`,
  );
  return [
    `SystemModstamp <= ${assertSoqlDateTime(changedSince)}`,
    ...(where?.trim() ? [`(${assertSoqlWhere(where)})`] : []),
    `(${held.join(' OR ')})`,
  ].join(' AND ');
}

/**
 * What a delta read leaves out of the fields that came since the object was
 * last read whole: `undefined` when no record it passes over holds a value
 * there. A field the source cannot count under is said without a number, and
 * so are the others when the count fails: the records may hold one.
 *
 * @param had - The fields the object was last read whole with.
 * @param now - Those the run writes ({@link fieldsSent}).
 * @param changedSince - The point the delta read starts from, as a SOQL literal.
 * @param count - The records of the source under a condition.
 */
export async function fieldsSinceWhole(
  object: Written & Pick<SyncObjectConfig, 'where'>,
  had: readonly string[],
  now: readonly string[],
  source: readonly SourceField[],
  changedSince: string,
  count: (where: string) => Promise<number>,
): Promise<SyncFieldsSince | undefined> {
  const before = new Set(had.map((name) => name.toLowerCase()));
  const came = now.filter((name) => !before.has(name.toLowerCase()));
  if (came.length === 0) return undefined;
  const described = new Map(source.map((field) => [field.name.toLowerCase(), field]));
  const counted: Array<{ target: string; field: SourceField }> = [];
  const uncounted: string[] = [];
  for (const target of came) {
    const field = described.get(sourceOf(object, target).toLowerCase());
    if (field && field.filterable !== false) counted.push({ target, field });
    else uncounted.push(target);
  }
  let records: number | undefined = 0;
  if (counted.length > 0) {
    const where = (): string =>
      passedOverWith(
        counted.map(({ field }) => field),
        changedSince,
        object.where,
      );
    records = await (async () => count(where()))().catch(() => undefined);
  }
  const fields = [...(records === 0 ? [] : counted.map(({ target }) => target)), ...uncounted];
  if (fields.length === 0) return undefined;
  return {
    fields,
    ...(records !== undefined && records > 0 && uncounted.length === 0 ? { records } : {}),
  };
}

/**
 * The fields that came since, of a run or of its simulation, in a sentence an
 * object with what writes their values: for a surface that shows no more of a
 * run than its outcome, a schedule or a pipeline step.
 */
export function fieldsSinceSaid(
  objects: ReadonlyArray<{ objectApiName: string; delta?: SyncDeltaOutcome }>,
): string[] {
  return objects.flatMap(({ objectApiName, delta }) => {
    if (!delta?.fieldsSince) return [];
    const { fields, records } = delta.fieldsSince;
    const hold =
      records === undefined
        ? 'records not changed since may hold'
        : `${records} ${records === 1 ? 'record' : 'records'} not changed since ` +
          (records === 1 ? 'holds' : 'hold');
    return [
      `the run writes ${fields.join(', ')} of ${objectApiName}, which it did not when it last ` +
        `read that object in full: ${hold} a value there that no delta run writes: have it ` +
        'written by a full run, "Run full next time" beside the configuration, or its mode set ' +
        'to full',
    ];
  });
}
