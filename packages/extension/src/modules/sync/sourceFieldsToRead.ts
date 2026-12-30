/**
 * The fields the read of an object of a Sync names in its source org.
 */

import type { SyncObjectConfig } from '@sandforge/shared';
import { describesNoField } from '../../core/metadata/describesNoField.js';

/**
 * `described`, or the refusal of an object whose describe names no field: its
 * records were then read by their ids alone, and an insert created as many
 * empty ones in the target. A deletion needs no more than the ids.
 *
 * @param described - The fields the source org's describe of the object lists.
 */
export function sourceFieldsToRead(
  { objectApiName, operation }: Pick<SyncObjectConfig, 'objectApiName' | 'operation'>,
  described: readonly string[],
): readonly string[] {
  if (described.length > 0) return described;
  if (operation === 'delete') return ['Id'];
  throw new Error(describesNoField(objectApiName, 'source org'));
}
