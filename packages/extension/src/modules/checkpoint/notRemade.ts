/**
 * Why a rewind left deleted a record its own undelete never brings back,
 * which it would have made again with a new Id had that been accepted.
 */

import {
  neverByItsOwnUndelete,
  NOT_UNDELETABLE,
  NOT_UNDELETABLE_WORDS,
} from '../../core/removal/recycleBin.js';

/** What makes such a record again. */
const MAKE_AGAIN_WORDS =
  'Make them again, with new Ids, or --accept-recreate on the command line, makes it again ' +
  'with a new Id.';

/**
 * Of a record the org answered is no longer in the recycle bin: its own words
 * say the opposite of what a read of the bin shows.
 */
export const NOT_REMADE_WORDS =
  'Salesforce still lists it as deleted but will not bring it back: emptied from the recycle ' +
  "bin, or kept there for good (the org answers 'UNDELETE_FAILED: Entity is not in the " +
  `recycle bin'). ${MAKE_AGAIN_WORDS}`;

/** {@link NOT_REMADE_WORDS}, of an object Salesforce never restores on its own. */
export const NOT_REMADE_ALONE_WORDS = `${NOT_UNDELETABLE_WORDS}. ${MAKE_AGAIN_WORDS}`;

/** What is said in place of `reason`, the org's answer of such a record. */
export const notRemadeWordsOf = (reason: string): string =>
  NOT_UNDELETABLE.test(reason) ? NOT_REMADE_ALONE_WORDS : NOT_REMADE_WORDS;

/**
 * The reasons of an object's undeletes, `words` in place of each the org
 * gives of a record its own undelete never brings back; without them when
 * `words` is absent.
 */
export function neverBackSaidAs(
  reasons: readonly string[],
  words?: (reason: string) => string,
): string[] {
  return reasons.flatMap((reason) => {
    if (neverByItsOwnUndelete(reason) === undefined) return [reason];
    return words ? [words(reason)] : [];
  });
}
