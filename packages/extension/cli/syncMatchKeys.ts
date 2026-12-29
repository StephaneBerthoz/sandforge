/**
 * `sandforge sync --match <Object>=<Field>[,<Field>…]`: the fields an object
 * is matched on in the target (`SyncObjectConfig.matchKey`), read from the
 * line, and the line a run and a dry run print of what the read of its key
 * found. Names and counts alone, never a value.
 */

import {
  syncMatchKeyRefusal,
  type SyncMatchKeyOutcome,
  type SyncObjectConfig,
} from '@sandforge/shared';

/** The flag that matches an object on fields. */
export const MATCH_FLAG = '--match';

/** A field or an object API name: letter-prefixed, alphanumeric and underscore. */
const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/**
 * The fields each object of the line is matched on, by object, or why the
 * line is refused before any org is reached: a value that is not
 * `Object=Field[,Field…]`, an object not given with `--object`, or given
 * with `--object <Object>:<ExternalId>` — one key or the other —, an object
 * given twice, or a key `syncMatchKeyRefusal` refuses: more than five
 * fields, `Id`, a field twice.
 *
 * @param values - Each value given to `--match`.
 * @param objects - The objects of `--object`, with the External ID of each.
 * @param operation - The line's `--operation`: an update is kept, anything
 *   else matched on fields is an upsert.
 */
export function matchKeysOfLine(
  values: readonly string[],
  objects: ReadonlyArray<{ objectApiName: string; externalIdField?: string }>,
  operation: SyncObjectConfig['operation'],
): { keys: Map<string, string[]> } | { refusal: string } {
  const keys = new Map<string, string[]>();
  for (const value of values) {
    const at = value.indexOf('=');
    const objectApiName = at > 0 ? value.slice(0, at) : '';
    const fields =
      at > 0
        ? value
            .slice(at + 1)
            .split(',')
            .map((field) => field.trim())
        : [];
    if (
      !API_NAME.test(objectApiName) ||
      fields.length === 0 ||
      fields.some((field) => !API_NAME.test(field))
    ) {
      return { refusal: `${MATCH_FLAG} wants "Object=Field[,Field...]", not "${value}".` };
    }
    const given = objects.find(
      (o) => o.objectApiName.toLowerCase() === objectApiName.toLowerCase(),
    );
    if (!given) {
      return {
        refusal: `${MATCH_FLAG} ${objectApiName}: give the object with --object ${objectApiName} too.`,
      };
    }
    if (given.externalIdField !== undefined) {
      return {
        refusal:
          `${given.objectApiName} is given with --object ${given.objectApiName}:` +
          `${given.externalIdField} and ${MATCH_FLAG}: match it on an External ID or on fields, ` +
          'not both.',
      };
    }
    if (keys.has(given.objectApiName)) {
      return { refusal: `${MATCH_FLAG} names ${given.objectApiName} twice: give its fields once.` };
    }
    const refusal = syncMatchKeyRefusal({
      objectApiName: given.objectApiName,
      matchKey: fields,
      operation: operation === 'update' ? 'update' : 'upsert',
      fieldMappings: [],
      addOnFields: [],
    });
    if (refusal !== undefined) return { refusal };
    keys.set(given.objectApiName, fields);
  }
  return { keys };
}

/**
 * What the read of an object's key found, as a run and a dry run print it:
 * the records found, which the write updates, those found by none, which an
 * upsert creates, those refused for their key, and the key's fields written
 * as read.
 */
export function matchKeyLine(matchKey: SyncMatchKeyOutcome): string {
  const refused = [
    matchKey.ambiguous > 0 ? `${matchKey.ambiguous} held by several target records` : '',
    matchKey.repeated > 0 ? `${matchKey.repeated} sharing their key with another row` : '',
    matchKey.empty > 0 ? `${matchKey.empty} with an empty key field` : '',
    matchKey.parentNotFound
      ? `${matchKey.parentNotFound} naming in it a record the target does not hold`
      : '',
  ].filter((part) => part !== '');
  return (
    `matched on ${matchKey.fields.join(', ')}: ${matchKey.found} found in the target, ` +
    `${matchKey.notFound} not found` +
    (refused.length > 0 ? `; refused for their key: ${refused.join(', ')}` : '') +
    (matchKey.keptAsRead.length > 0
      ? `; ${matchKey.keptAsRead.join(', ')} written as read: the key finds the records by ` +
        `${matchKey.keptAsRead.length === 1 ? 'it' : 'them'}`
      : '')
  );
}
