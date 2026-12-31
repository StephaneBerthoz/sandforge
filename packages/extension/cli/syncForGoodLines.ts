/**
 * What a Sync says of the records it deletes that no removal brings back, and
 * of those the target deletes along with them, on stderr under `--json` as in
 * its lines without it. The summary alone held their counts: a pipeline that
 * read stderr saw 40 records to delete, and not that 12 of them were gone for
 * good, nor that tasks someone made in the target went with them.
 */

/** The words every note of it holds: a run's, and a dry run's. */
const FOR_GOOD =
  /\b(?:the removal of the run|its removal) (?:cannot|could not|may not) (?:bring|make) /i;

/** The words of those on what the target deletes along, a run's and a dry run's, or was not read of it. */
const GOES_ALONG =
  /^With the .* the target (?:would also delete|also deleted) |: more may go with them than is said\.$/;

/** Whether a note of an object says that what the run deleted cannot be brought back. */
export const saysForGood = (note: string): boolean => FOR_GOOD.test(note);

/** Whether it says what the target deletes along with what the run deletes. */
export const saysGoneAlong = (note: string): boolean => GOES_ALONG.test(note);

/**
 * Both notes of a dry run, over every object. None when its removal would
 * bring back all it deletes and nothing goes along with it. A run's own stand
 * among the refusals of its objects, which the command says either way.
 */
export function syncForGoodLines(objects: ReadonlyArray<{ notes?: readonly string[] }>): string[] {
  return objects.flatMap(({ notes = [] }) =>
    notes.filter((note) => saysForGood(note) || saysGoneAlong(note)),
  );
}
