/**
 * The relations between contacts and accounts an undo counts as come back
 * with the contact or the account it brought back, read again: Salesforce
 * brings back a relation deleted with one of the two, and none whose contact
 * and account were both deleted (see `rewindRelations.ts`). A rewind deletes
 * such a relation on its own and says so before it runs; but the account it
 * names may have been deleted by someone since, or the rewind run by a
 * version that told the relation as going with that account, whose undo then
 * said the org was back as it was.
 */

import { ACCOUNT_CONTACT_RELATION } from '../../core/common/platformRecords.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import type { ParentedSpool } from './rewindJournal.js';
import { RecordKeySet } from './spooledRunRecords.js';

/**
 * Of the relations that went with a record the undo brought back, those the
 * org does not hold now, by id.
 *
 * @param along - What went with each record of the bring-back, beside it.
 * @param back - Whether the undo brought back a record, by its id.
 * @throws When the org refuses the read.
 */
export async function relationsNotBack(
  org: Pick<RemovalOrg, 'query'>,
  along: Pick<ParentedSpool, 'pages'>,
  back: (id: string) => boolean,
): Promise<string[]> {
  const lost: string[] = [];
  for await (const page of along.pages(ACCOUNT_CONTACT_RELATION)) {
    const came = page.filter(({ parent }) => back(parent)).map(({ id }) => id);
    const live = new RecordKeySet();
    for (const list of idLists(came)) {
      const { records } = await org.query(
        `SELECT Id FROM ${ACCOUNT_CONTACT_RELATION} WHERE Id IN (${list})`,
      );
      for (const { Id } of records as Array<{ Id?: unknown }>) {
        if (typeof Id === 'string') live.add(Id);
      }
    }
    for (const id of came) if (!live.has(id)) lost.push(id);
  }
  return lost;
}
