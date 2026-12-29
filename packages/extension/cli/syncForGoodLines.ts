/**
 * What a Sync says of the records it deletes that no removal brings back, on
 * stderr under `--json` as in its lines without it. The summary alone held
 * their count: a pipeline that read stderr saw 40 records to delete, and not
 * that 12 of them were gone for good.
 */

/** The words every note of it holds: a run's, and a dry run's. */
const FOR_GOOD =
  /\b(?:the removal of the run|its removal) (?:cannot|could not|may not) (?:bring|make) /i;

/** Whether a note of an object says that what the run deleted cannot be brought back. */
export const saysForGood = (note: string): boolean => FOR_GOOD.test(note);

/**
 * Those notes of a dry run, over every object. None when its removal would
 * bring back all it deletes. A run's own stand among the refusals of its
 * objects, which the command says either way.
 */
export function syncForGoodLines(objects: ReadonlyArray<{ notes?: readonly string[] }>): string[] {
  return objects.flatMap(({ notes = [] }) => notes.filter(saysForGood));
}
