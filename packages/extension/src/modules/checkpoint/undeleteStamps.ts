import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { datedByStamp } from '../../core/common/readByStamp.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';

/** What the read needs of the org. */
interface Queries {
  query(soql: string): Promise<{ records: unknown[] }>;
}

/**
 * What an undelete left on the records it brought back, by id, whoever the
 * org names their last modifier, and on the children named as coming back
 * with each: the org dated them in the same second. Best effort: a read that
 * fails is said, among `notes`.
 *
 * @param children - By the first fifteen characters of a record's id, the ids
 *   of what comes back with it.
 */
export async function undeleteStamps(
  { org, notes }: { org: Queries; notes: string[] },
  objectApiName: string,
  ids: readonly string[],
  children: ReadonlyMap<string, readonly string[]>,
): Promise<Record<string, string>> {
  const stamps: Record<string, string> = {};
  const object = assertSoqlIdentifier(objectApiName);
  const dated = datedByStamp(org, objectApiName);
  try {
    for (const list of idLists(ids, RECORDS_PER_CALL)) {
      const answer = await dated.query(
        `SELECT Id, LastModifiedDate FROM ${object} WHERE Id IN (${list})`,
      );
      for (const row of answer.records as Array<Record<string, unknown>>) {
        const { Id: id, LastModifiedDate: at } = row;
        if (typeof id !== 'string' || typeof at !== 'string') continue;
        stamps[id] = at;
        for (const child of children.get(id.slice(0, 15)) ?? []) stamps[child] = at;
      }
    }
  } catch (err: unknown) {
    notes.push(
      `What bringing back ${objectApiName} records left on them could not be read ` +
        `(${extractErrorMessage(err)}): the second pass may read them as changed by someone else.`,
    );
  }
  return stamps;
}
