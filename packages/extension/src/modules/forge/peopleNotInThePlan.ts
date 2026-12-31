/**
 * The objects a run writes whose `Name` it replaces as a person's and whose
 * plan did not name them: a required parent read by its id, which no node of
 * the graph held, or a node read under another mode or by a version before.
 * Nothing said why their names changed.
 */

import type { ForgeGraphNode } from '@sandforge/shared';

import { isPersonObject } from '../dataops/personObjects.js';
import type { ForgeRunAnonymization } from './ForgeAnonymizer.js';
import type { ExecutionObjectError, FieldInfo } from './ForgeExecutor.js';
import { noteOf } from './stages/LeftOutOfScope.js';

/** What of a run says what its plan named, and takes its notes. */
export interface NotesOfPeople {
  readonly graph: {
    readonly nodes: ReadonlyArray<
      Pick<ForgeGraphNode, 'objectApiName' | 'included' | 'piiFieldFacts'>
    >;
  };
  readonly errors: ExecutionObjectError[];
}

/**
 * Add to the run's notes, once, that it replaces the `Name` of an object as a
 * person's by the object's own fields, unless its plan named it. The note
 * fails no record.
 *
 * @param selected - The fields the run anonymizes in the rows it is to write.
 * @param fields - The object's source fields.
 */
export function sayPeopleNotInThePlan(
  run: NotesOfPeople,
  { everything }: Pick<ForgeRunAnonymization, 'everything'>,
  objectApiName: string,
  selected: readonly string[],
  fields: readonly FieldInfo[],
): void {
  if (!everything || !selected.includes('Name') || !isPersonObject(objectApiName, fields)) return;
  const inThePlan = run.graph.nodes.some(
    (node) =>
      node.objectApiName === objectApiName &&
      node.included &&
      node.piiFieldFacts?.Name?.ofItsPeople === true,
  );
  if (inThePlan) return;
  const note = noteOf(
    objectApiName,
    "its Name, as a person's",
    `The Name of ${objectApiName} is replaced as a person's name, which the plan did not say: ` +
      'the object has a first or last name, a birthdate or a personal email or phone, so its ' +
      'records are treated as people. A number typed there is replaced too.',
  );
  const { recordSummary } = note.samples[0];
  if (run.errors.some(({ samples }) => samples[0]?.recordSummary === recordSummary)) return;
  run.errors.push(note);
}
