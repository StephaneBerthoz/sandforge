/**
 * The relations of emails a copy leaves out for want of an address, told
 * before it runs: its preview counted each as a record to write, where the
 * target takes none of an address its email went in without
 * (`settleEmailRelations`).
 */

import { RECIPIENTS } from '../../core/common/emailRelations.js';
import { fieldsACloneReads, type CloneField, type TargetFieldTaken } from './cloneFields.js';

/**
 * The lists of addresses the emails of a copy go in without: hidden from the
 * user who reads the source, or closed to the one who writes the target. None
 * when the target does not say what it takes.
 *
 * @param source - The fields of `EmailMessage` as the source describes them.
 * @param target - The same in the target.
 */
export function emailListsLeftOut(
  source: readonly CloneField[],
  target: readonly TargetFieldTaken[],
): string[] {
  if (target.length === 0) return [];
  const read = new Set(fieldsACloneReads(source, target));
  const taken = new Set(target.flatMap(({ name, createable }) => (createable ? [name] : [])));
  return RECIPIENTS.filter((list) => !read.has(list) || !taken.has(list));
}

/** The SOQL condition of the relations of `lists`, or of all the others. */
export function relationsOfLists(lists: readonly string[], others = false): string {
  const named = lists.map((list) => `'${list}'`).join(', ');
  return `RelationType ${others ? 'NOT IN' : 'IN'} (${named})`;
}
