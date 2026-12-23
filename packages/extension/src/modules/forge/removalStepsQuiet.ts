/**
 * What the command line says of a removal that takes a whole run back when
 * nothing fires as it writes: the objects of each step, named. It said
 * "nothing fires on the 2 object(s) it writes records of" of the removal of
 * a seed of tasks, which named one object to remove: the duplicate record
 * sets of a run that kept its user are among its deletes, read with the
 * tasks, and a count told nobody which objects were read. Of a Frozen load
 * swept as it was removed, the count was 4 for two objects named.
 */

import type { ForgeRemovalStep, ForgeRemovalSteps } from '@sandforge/shared';
import { DUPLICATE_SET_OBJECT } from './duplicateRecordSets.js';

/** What a step of a removal that takes a whole run back does to the record it fires on, as the command line says it. */
export const REMOVAL_STEP_WORDS: Readonly<Record<Exclude<ForgeRemovalStep, 'delete'>, string>> = {
  bringBack: 'brought back from the recycle bin',
  recreate: 'made again with a new Id',
  giveBack: 'given back its values from before the run',
  setToDraft: 'set back to Draft before its delete',
};

/** The steps other than the delete, in the order a removal writes them. */
const OTHER_STEPS: ReadonlyArray<Exclude<ForgeRemovalStep, 'delete'>> = [
  'bringBack',
  'recreate',
  'giveBack',
  'setToDraft',
];

/** The most objects a list of the line names: a Frozen load of 80 objects named all 80. */
const NAMED_AT_MOST = 5;

/** `A`, `A and B`, `A, B and C`; past {@link NAMED_AT_MOST}, the first ones and how many more. */
export function namesOf(objects: readonly string[]): string {
  if (objects.length > NAMED_AT_MOST) {
    return (
      `${objects.slice(0, NAMED_AT_MOST).join(', ')} and ` +
      `${objects.length - NAMED_AT_MOST} more`
    );
  }
  return objects.length <= 1
    ? (objects[0] ?? '')
    : `${objects.slice(0, -1).join(', ')} and ${objects[objects.length - 1]}`;
}

/**
 * What the line says of the duplicate record sets among the deletes: the
 * removal reads them for the sets of the records it takes, and deletes only
 * those it finds — of a seed of tasks, never one. Said as an object it
 * deletes records of, the line promised a delete no run of tasks makes.
 */
const SETS_READ = 'which it reads for sets of those records to delete';

/** A step's objects, each once, in the order the step names them. */
function objectsOf(steps: ForgeRemovalSteps, step: ForgeRemovalStep): string[] {
  return [...new Set(steps[step] ?? [])];
}

/**
 * The line that says nothing fires as a removal writes `steps`, its objects
 * named, five a list at most: those it deletes records of first, the
 * duplicate record sets it reads apart, then each other step apart, in the
 * order it writes them; none written, that it writes nothing.
 *
 * @param onlyDeletes - Whether what writes them only deletes (a sweep): its
 *   line says it deletes no record, never that it writes none.
 */
export function quietStepsWords(steps: ForgeRemovalSteps, onlyDeletes = false): string {
  const all = objectsOf(steps, 'delete');
  const sets = all.includes(DUPLICATE_SET_OBJECT);
  const deleted = all.filter((objectApiName) => objectApiName !== DUPLICATE_SET_OBJECT);
  const deletes =
    deleted.length > 0
      ? `${namesOf(deleted)}, the ${deleted.length === 1 ? 'object' : 'objects'} it deletes ` +
        `records of${sets ? `, nor on ${DUPLICATE_SET_OBJECT}, ${SETS_READ}` : ''}`
      : sets
        ? `${DUPLICATE_SET_OBJECT}, which it reads for sets of the run's records to delete`
        : undefined;
  const clauses = [
    ...(deletes !== undefined ? [deletes] : []),
    ...OTHER_STEPS.flatMap((step) => {
      const objects = objectsOf(steps, step);
      return objects.length > 0 ? [`${namesOf(objects)}, ${REMOVAL_STEP_WORDS[step]}`] : [];
    }),
  ];
  return clauses.length > 0
    ? `nothing fires on ${clauses.join('; nor on ')}`
    : `nothing fires: it ${onlyDeletes ? 'deletes' : 'writes'} no record`;
}
