/**
 * What the org's recycle bin says of records a read no longer finds.
 */

import { assertSoqlIdentifier } from '../common/soqlValidator.js';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { idLists } from '../../modules/dataops/RecordRemoval.js';
import type { DeleteMode, DeletionOrg } from './deleteRecords.js';

/** What the org answers an undelete of a record it will not bring back, in its words. */
export const NOT_IN_BIN = /Entity is not in the recycle bin/;

/**
 * Why a record the org answered "not in the recycle bin" for still reads as
 * in it, in words that say so: the org's own say the opposite of what a read
 * of the bin shows. Salesforce lists a record emptied from the bin as deleted
 * until it deletes it for good — half an hour later still, a day later no
 * longer, on a scratch org — and keeps there for good one deleted on its own
 * before a record it hangs from.
 */
export const KEPT_IN_BIN_WORDS =
  'Salesforce still lists it as deleted but will not bring it back: emptied from the recycle ' +
  'bin, or kept there for good — deleted on its own, then a record it hangs from was deleted ' +
  'after it, it can no longer come back, with that record or without; deleted with a record ' +
  'still in the bin, it comes back only with that record ' +
  "(the org answers 'UNDELETE_FAILED: Entity is not in the recycle bin')";

/**
 * What the org answers an undelete of a record of an object it never brings
 * back on its own, in its words: the relation of a contact to an account
 * (`AccountContactRelation`), the link of a file.
 */
export const NOT_UNDELETABLE = /Entity type is not undeletable/;

/** Why such a record that is not back once every undelete is through never will be. */
export const NOT_UNDELETABLE_WORDS =
  'Salesforce never restores a record of this object on its own: one comes back only with the ' +
  'record its delete went with, and one deleted before that record does not ' +
  "(the org answers 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Entity type is not undeletable')";

/**
 * The org's answers to an undelete that no other undelete of the same record
 * changes, each with the words that say so: such a record is back with
 * another one, or never.
 */
export const NEVER_BY_ITS_OWN_UNDELETE: ReadonlyArray<{ answer: RegExp; words: string }> = [
  { answer: NOT_IN_BIN, words: KEPT_IN_BIN_WORDS },
  { answer: NOT_UNDELETABLE, words: NOT_UNDELETABLE_WORDS },
];

/** The words for such an answer; undefined for any other: the next undelete may well bring it back. */
export function neverByItsOwnUndelete(reason: string): string | undefined {
  return NEVER_BY_ITS_OWN_UNDELETE.find(({ answer }) => answer.test(reason))?.words;
}

/**
 * What a read of the recycle bin found of some records: those it reads
 * deleted, by key, and whether that says they are in the bin.
 *
 * `inBin` is never more than what a read can tell. A record emptied from the
 * bin reads deleted as one still in it (P11), and so does a record deleted
 * for good: asked live, an account deleted by a `hardDelete` job read
 * `IsDeleted = true` through `queryAll`, its contacts with it, and the
 * undelete of each answered "Entity is not in the recycle bin". Only an
 * undelete's answer tells. So of a pass that deleted for good, what reads
 * deleted is gone, never in the bin.
 */
export type BinReading =
  | {
      /** Keys of the records the bin read deleted. */
      deleted: Set<string>;
      /**
       * Whether those may be in the bin: false for a pass that deleted for
       * good, whatever the read says.
       */
      inBin: boolean;
    }
  | { error: string };

/**
 * Of the records of one object a read did not find, those the org's recycle
 * bin holds, by key: deleted. The rest are out of the session's sight — kept
 * from it by sharing, or owned by a user whose records it does not reach — or
 * deleted for good, as the org deletes some objects. Why the bin could not be
 * read, when it could not: then none of them is taken for gone.
 *
 * @param mode - How the pass that deleted them deleted: of one that deleted
 *   for good, what reads deleted is never said to be in the bin.
 */
export async function recycleBinOf(
  org: Pick<DeletionOrg, 'queryDeleted'>,
  objectApiName: string,
  ids: readonly string[],
  mode: DeleteMode = 'recycle',
): Promise<BinReading> {
  const object = assertSoqlIdentifier(objectApiName);
  const deleted = new Set<string>();
  try {
    for (const list of idLists(ids)) {
      const answer = await org.queryDeleted(
        `SELECT Id FROM ${object} WHERE Id IN (${list}) AND IsDeleted = true`,
      );
      for (const row of answer.records) {
        const id = (row as { Id?: unknown } | null)?.Id;
        if (typeof id === 'string') deleted.add(id.slice(0, 15));
      }
    }
  } catch (err: unknown) {
    return { error: extractErrorMessage(err) };
  }
  return { deleted, inBin: mode !== 'hard' };
}
