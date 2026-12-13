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

/** `A`, `A and B`, `A, B and C`. */
function namesOf(objects: readonly string[]): string {
  return objects.length <= 1
    ? (objects[0] ?? '')
    : `${objects.slice(0, -1).join(', ')} and ${objects[objects.length - 1]}`;
}

/** A step's objects, each once, in the order the step names them. */
function objectsOf(steps: ForgeRemovalSteps, step: ForgeRemovalStep): string[] {
  return [...new Set(steps[step] ?? [])];
}

/**
 * The line that says nothing fires as a removal writes `steps`, its objects
 * named: those it deletes records of first, then each other step apart, in
 * the order it writes them; none written, that it writes nothing.
 *
 * @param onlyDeletes - Whether what writes them only deletes (a sweep): its
 *   line says it deletes no record, never that it writes none.
 */
export function quietStepsWords(steps: ForgeRemovalSteps, onlyDeletes = false): string {
  const deleted = objectsOf(steps, 'delete');
  const clauses = [
    ...(deleted.length > 0
      ? [
          `${namesOf(deleted)}, the ${deleted.length === 1 ? 'object' : 'objects'} it deletes ` +
            'records of',
        ]
      : []),
    ...OTHER_STEPS.flatMap((step) => {
      const objects = objectsOf(steps, step);
      return objects.length > 0 ? [`${namesOf(objects)}, ${REMOVAL_STEP_WORDS[step]}`] : [];
    }),
  ];
  return clauses.length > 0
    ? `nothing fires on ${clauses.join('; nor on ')}`
    : `nothing fires: it ${onlyDeletes ? 'deletes' : 'writes'} no record`;
}
