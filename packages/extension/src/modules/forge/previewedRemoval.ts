/**
 * How the removal a preview reads would end: by the rule the removal itself
 * ends by (`removalStatus`), its counts read off the preview's. A preview
 * ended on 0 above an account it said it would keep for an opportunity that
 * stays, and the removal that followed ended partial, exit 3: a job that read
 * the preview's code took it that everything would go.
 */

import type {
  ForgeRelationsGivenBack,
  ForgeUndoObjectResult,
  ForgeUndoStatus,
} from '@sandforge/shared';
import type { RemovalPreviewObject, RunRemovalOutcome } from './ForgeRunRemoval.js';
import { removalStatusWithRelations } from './relationsGivenBack.js';
import { removalStatus } from './removalOutcome.js';

/** One object of a preview, whatever wrote its records: what tells what a removal leaves of it. */
export type PreviewedObject = Pick<
  RemovalPreviewObject,
  | 'objectApiName'
  | 'planned'
  | 'toDelete'
  | 'alreadyGone'
  | 'keptChanged'
  | 'keptRedated'
  | 'keptChangedDuring'
  | 'keptDependents'
  | 'heldBy'
  | 'heldUnread'
  | 'undeletable'
  | 'notVisible'
  | 'unread'
>;

/**
 * An object of a preview as the removal would count it, the org refusing none
 * of what it sends: those it may not delete, and those it could not read, are
 * among its refused.
 */
export function previewedResult(object: PreviewedObject): ForgeUndoObjectResult {
  return {
    objectApiName: object.objectApiName,
    planned: object.planned,
    deleted: object.toDelete,
    alreadyGone: object.alreadyGone,
    keptChanged: object.keptChanged,
    keptDependents: object.keptDependents ?? 0,
    refused: object.undeletable + object.unread,
    notVisible: object.notVisible,
    heldBy: object.heldBy ?? [],
    unchecked: [],
    reasons: [],
  };
}

/**
 * How the removal of what a preview read would end, what it would do of the
 * relations of contacts the run filled counted with it when it says so.
 */
export function previewedRemovalStatus(
  objects: readonly PreviewedObject[],
  relations?: ForgeRelationsGivenBack,
): ForgeUndoStatus {
  return removalStatusWithRelations(removalStatus(objects.map(previewedResult), false), relations);
}

/** What tells a record by either length of its id. */
const keyOf = (id: string): string => id.slice(0, 15);

/** What a preview says of the run's records its removal would leave, one by one. */
export type LeftOneByOne = Pick<RunRemovalOutcome, 'previewKept' | 'previewUnseen'>;

/**
 * The records of the run, by key, the removal a preview read would leave one
 * by one: those it would keep, and those it found nowhere or could not read,
 * which it deletes none of. Counted as going, an account out of the user's
 * sight was one the list of a sweep said the removal would delete, ending on
 * 0, and that removal left it and ended on 3.
 */
export function leftOneByOne({ previewKept, previewUnseen }: LeftOneByOne): ReadonlySet<string> {
  return new Set([...(previewKept ?? []), ...(previewUnseen ?? [])]);
}

/**
 * Whether the removal a preview read takes the record of the run of a key,
 * the first fifteen characters of its id: of those the run `created`, all but
 * what it would leave ({@link leftOneByOne}) and what the user may not delete.
 * What the sweep asked with it finds above one of these, or pointed at by one,
 * stays with it (`SweepParts.foreseen`).
 */
export function takenByRemoval(
  created: ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>,
  { undeletable = [], ...outcome }: Pick<RunRemovalOutcome, 'undeletable'> & LeftOneByOne,
): (key: string) => boolean {
  const notDeletable = new Set(undeletable.map(({ objectApiName }) => objectApiName));
  const left = leftOneByOne(outcome);
  const going = new Set(
    created.flatMap(({ objectApiName, ids }) =>
      notDeletable.has(objectApiName) ? [] : ids.map(keyOf).filter((key) => !left.has(key)),
    ),
  );
  return (key) => going.has(key);
}
