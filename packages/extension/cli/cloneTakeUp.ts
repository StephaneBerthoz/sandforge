/**
 * What a clone says when rows of it were never sent, for the person who runs
 * it to have the rest: its journal takes it up (`--resume`).
 *
 * Told nothing, a run whose target went away read as one the target had
 * refused records of, and its journal as one that had ended.
 */
import { typedWord } from './invocation.js';

/** The line of a run stopped because `target` could no longer be written to: why, and how it goes on. */
export function targetLostLine(why: string, target: string, journal: string | undefined): string {
  return (
    `${why} If the session of ${target} expired, "sf org login web --alias ${typedWord(target)}" ` +
    'signs in again. ' +
    (journal === undefined
      ? 'Then run the clone again.'
      : `Then the same line with --resume ${typedWord(journal)} writes what is left, and nothing twice.`)
  );
}

/** The line of a run that went to its end past calls to `target` that threw, rows of `objects` never sent. */
export function cutShortLine(objects: readonly string[], target: string, journal: string): string {
  return (
    `${objects.join(', ')}: a call to ${target} failed, and the records after it were never sent. ` +
    `The same line with --resume ${typedWord(journal)} sends them, and nothing twice.`
  );
}
