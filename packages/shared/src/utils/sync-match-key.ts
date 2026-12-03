/**
 * The fields a Sync object is matched on in the target (`SyncObjectConfig.matchKey`),
 * and why a configuration that names them is refused before a run starts.
 *
 * Between two orgs that share no ids — two scratch orgs, two Developer
 * Editions, sandboxes of two productions — and a target with no External ID,
 * an upsert had nothing to find a record by and an update named the source's
 * id, which the target never issued: a configuration synced again duplicated
 * its records or updated none. Creating an External ID field in the target
 * would change its metadata, which SandForge never does; a key of the
 * target's own fields finds the records instead.
 */

import type { SyncDirection, SyncObjectConfig } from '../types/sync.types.js';

/** The most fields a key may hold. */
export const SYNC_MATCH_KEY_MAX_FIELDS = 3;

/** A field API name, as the bridge accepts one. */
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** The mapping types that write a value of their own, the same in every record. */
const OWN_VALUE_MAPPINGS: ReadonlySet<string> = new Set(['constant', 'formula', 'add_on']);

/**
 * The fields an object is matched on, each trimmed, or `undefined` when it is
 * not: no key, an empty one, or an operation that finds no record by one — a
 * delete a delta run carries is written from the object's own configuration,
 * key and all, and finds its records by their ids.
 */
export function syncMatchKeyOf(
  object: Pick<SyncObjectConfig, 'matchKey' | 'operation'>,
): string[] | undefined {
  if (object.operation !== 'upsert' && object.operation !== 'update') return undefined;
  const fields = (object.matchKey ?? []).map((field) => field.trim()).filter((f) => f !== '');
  return fields.length > 0 ? fields : undefined;
}

/**
 * Why an object's key is refused before a run reads anything, in a sentence
 * that names the object, or `undefined` when it holds. Nothing is refused of
 * an object without a key.
 *
 * - one to {@link SYNC_MATCH_KEY_MAX_FIELDS} field names, none twice in any case;
 * - an upsert or an update: an insert finds no record, a delete finds its own;
 * - not with an External ID field: one key or the other;
 * - not `Id`, which belongs to the source org;
 * - not on a bidirectional run, which reads the target by its External ID or its id;
 * - not a field an add-on, a constant or a formula writes: every row would
 *   then hold the same key, as `deletionKeyOf` refuses it for a delete.
 *
 * @param direction - The configuration's direction, when known.
 */
export function syncMatchKeyRefusal(
  object: Pick<
    SyncObjectConfig,
    'objectApiName' | 'matchKey' | 'operation' | 'externalIdField' | 'addOnFields' | 'fieldMappings'
  >,
  direction?: SyncDirection,
): string | undefined {
  const given = (object.matchKey ?? []).map((field) => field.trim()).filter((f) => f !== '');
  if (given.length === 0) return undefined;
  const name = object.objectApiName;
  const notStarted = ' The sync was not started.';
  if (object.operation !== 'upsert' && object.operation !== 'update') {
    return (
      `${name} is matched on ${given.join(', ')}, but written by ${object.operation}, which ` +
      `finds no record by a key: set its operation to upsert or update, or clear the fields ` +
      `it is matched on.${notStarted}`
    );
  }
  if ((object.externalIdField ?? '').trim() !== '') {
    return (
      `${name} names an External ID field (${object.externalIdField?.trim()}) and fields to ` +
      `match on (${given.join(', ')}): keep one key or the other.${notStarted}`
    );
  }
  if (given.length > SYNC_MATCH_KEY_MAX_FIELDS) {
    return (
      `${name} is matched on ${given.length} fields: a key holds ` +
      `${SYNC_MATCH_KEY_MAX_FIELDS} at most.${notStarted}`
    );
  }
  const malformed = given.find((field) => !FIELD_NAME.test(field));
  if (malformed !== undefined) {
    return `${name}: "${malformed}" is not a field API name to match on.${notStarted}`;
  }
  const seen = new Set<string>();
  for (const field of given) {
    const key = field.toLowerCase();
    if (seen.has(key)) {
      return `${name} is matched on ${field} twice: name each field once.${notStarted}`;
    }
    seen.add(key);
  }
  if (seen.has('id')) {
    return (
      `${name} cannot be matched on Id: the id belongs to the source org, and the target has ` +
      `never issued it. Match on fields both orgs hold the same values in.${notStarted}`
    );
  }
  if (direction === 'bidirectional') {
    return (
      `${name} is matched on fields, which a run that writes both ways does not do: it reads ` +
      `the target by an External ID or by the id. Write source to target, or match on an ` +
      `External ID field.${notStarted}`
    );
  }
  const written = [
    ...(object.addOnFields ?? []).map((addOn) => addOn.fieldApiName),
    ...(object.fieldMappings ?? [])
      .filter((mapping) => OWN_VALUE_MAPPINGS.has(mapping.type))
      .map((mapping) => mapping.targetField),
  ];
  const own = written.find((field) => seen.has(field.trim().toLowerCase()));
  if (own !== undefined) {
    return (
      `${name} is matched on ${own}, which an add-on, a constant or a formula writes: every ` +
      `record would hold the same key. Match on fields the source's records hold.${notStarted}`
    );
  }
  return undefined;
}
