import type { SyncOperation } from '@sandforge/shared';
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
