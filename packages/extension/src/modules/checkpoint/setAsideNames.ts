/**
 * Which masking since a checkpoint wrote over a field its owner stopped
 * comparing.
 *
 * A rewind neither compares such a field nor writes it, so a masking of it
 * changes nothing of what it gives back to a record still in the org. A
 * record deleted before the masking is another matter: a masking reads live
 * records alone, the recycle bin holds that one with the value it had, and
 * its undelete puts that value back in the org, compared or not.
 */

import type { OrgCheckpoint } from '@sandforge/shared';
import { setAsideFields, spokenForFields } from './checkpointFields.js';

/**
 * The fields of `object` its owner stopped comparing, `Object.Field` as the
 * checkpoint names them, by each name a masking may have written them under,
 * in lower case: its own, and that of a field the org works out from it — the
 * total price of a product, from its unit one.
 */
export function setAsideNames(
  object: Pick<OrgCheckpoint['objects'][number], 'objectApiName' | 'fields'>,
  ignoredFields: readonly string[],
): ReadonlyMap<string, string> {
  const { objectApiName, fields } = object;
  const names = new Map<string, string>();
  for (const field of setAsideFields(objectApiName, fields, ignoredFields)) {
    const named = `${objectApiName}.${field}`;
    names.set(named.toLowerCase(), named);
  }
  for (const [other, field] of spokenForFields(objectApiName, fields)) {
    const named = names.get(`${objectApiName}.${field}`.toLowerCase());
    if (named !== undefined) names.set(`${objectApiName}.${other}`.toLowerCase(), named);
  }
  return names;
}
