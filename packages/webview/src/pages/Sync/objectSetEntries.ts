import type { SyncMatchedObject, SyncOperation } from '@sandforge/shared';
import type { ObjectSetEntry } from './ObjectSetEditor';

/** The objects of a configuration as it came over the bridge, each one that names its object. */
export function configObjects(config: Record<string, unknown>): Array<Record<string, unknown>> {
  const objects = config.objects;
  if (!Array.isArray(objects)) return [];
  return objects.filter(
    (raw): raw is Record<string, unknown> =>
      typeof raw === 'object' && raw !== null && typeof raw.objectApiName === 'string',
  );
}

/** An object a configuration matches in the target and never writes, as the pages name it. */
export type MatchedOnly = Pick<SyncMatchedObject, 'objectApiName' | 'matchKey'>;

/** Those of a configuration as it came over the bridge, each one that names its object and key. */
export function matchedOnlyOf(config: Record<string, unknown>): MatchedOnly[] {
  const matched: unknown = config.matched;
  if (!Array.isArray(matched)) return [];
  return matched.flatMap((raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return [];
    const { objectApiName, matchKey } = raw as Record<string, unknown>;
    if (typeof objectApiName !== 'string' || !Array.isArray(matchKey)) return [];
    return [
      { objectApiName, matchKey: matchKey.filter((f): f is string => typeof f === 'string') },
    ];
  });
}

/**
 * What a row of the object set shows of an object of a configuration: the
 * Migration page's editor, and the execute step of a saved configuration
 * Sync opens, which says what each object does as Review does.
 */
export function objectSetEntryOf(obj: Record<string, unknown>): ObjectSetEntry {
  const matchKey = Array.isArray(obj.matchKey)
    ? obj.matchKey.filter((field): field is string => typeof field === 'string')
    : [];
  return {
    objectApiName: String(obj.objectApiName),
    operation: (typeof obj.operation === 'string' ? obj.operation : 'insert') as SyncOperation,
    externalIdField: typeof obj.externalIdField === 'string' ? obj.externalIdField : '',
    batchSize: typeof obj.batchSize === 'number' ? obj.batchSize : 200,
    where: typeof obj.where === 'string' ? obj.where : '',
    // Matched on fields: the row shows them, in the mode that takes them.
    ...(matchKey.length > 0 ? { keyMode: 'fields' as const, matchKey: matchKey.join(', ') } : {}),
    ...(obj.relatedOnly === true ? { relatedOnly: true } : {}),
  };
}

/**
 * The fields a row is matched on in the target, as its configuration
 * carries them (`SyncObjectConfig.matchKey`): of an update or an upsert in
 * the fields mode, each named once trimmed; none for any other row, or a box
 * left empty.
 */
export function matchKeyOfEntry(entry: ObjectSetEntry): string[] | undefined {
  if (entry.keyMode !== 'fields') return undefined;
  if (entry.operation !== 'update' && entry.operation !== 'upsert') return undefined;
  const fields = (entry.matchKey ?? '')
    .split(',')
    .map((field) => field.trim())
    .filter((field) => field !== '');
  return fields.length > 0 ? fields : undefined;
}

/**
 * An object of a configuration with what its row now shows: the operation,
 * the batch size, the filter, and the one key the row is on — the fields it is
 * matched on, or its External ID, as the extension takes one or the other.
 * A box left empty is no key and no filter; every other key of the object
 * stays as it was.
 */
export function objectOfEntry(
  obj: Record<string, unknown>,
  entry: ObjectSetEntry,
): Record<string, unknown> {
  const onFields =
    entry.keyMode === 'fields' && (entry.operation === 'update' || entry.operation === 'upsert');
  const next: Record<string, unknown> = {
    ...obj,
    operation: entry.operation,
    batchSize: entry.batchSize,
    externalIdField: onFields ? undefined : entry.externalIdField.trim() || undefined,
    matchKey: matchKeyOfEntry(entry),
    where: entry.where.trim() === '' ? undefined : entry.where,
  };
  for (const field of ['externalIdField', 'matchKey', 'where']) {
    if (next[field] === undefined) delete next[field];
  }
  return next;
}
