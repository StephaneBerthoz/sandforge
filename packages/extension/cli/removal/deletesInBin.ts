/**
 * What a call of a run that deletes, and that the org may still be running,
 * has put in the recycle bin already, read by a preview of the run's removal.
 *
 * A REST call that broke once it was out is taken for running ten minutes
 * after it went, and its records for ones the org has yet to delete. The
 * removal reads the bin, and brings back at once those it finds there. Its
 * preview did not read it: it counted them all as left for the next removal,
 * and ended on 3 where the removal that followed ended well. A Bulk API job's
 * are left to it whole, as the removal leaves them.
 */
import { assertSoqlIdentifier } from '../../src/core/common/soqlValidator.js';
import { idLists, RECORDS_PER_CALL } from '../../src/modules/dataops/RecordRemoval.js';
import type { RemovalOrg } from '../../src/modules/forge/ForgeRunRemoval.js';
import type { CallStillRunning } from '../../src/modules/sync/unansweredCalls.js';

/**
 * `deleting`, less what is in the recycle bin of each REST call: one request
 * for 200 records, which is what such a call deletes at most. A call whose
 * every record is there is left out; one whose records cannot be read there
 * is handed back whole.
 */
export async function lessWhatIsInBin(
  org: Pick<RemovalOrg, 'queryDeleted'>,
  deleting: readonly CallStillRunning[],
): Promise<CallStillRunning[]> {
  const left: CallStillRunning[] = [];
  for (const one of deleting) {
    const { objectApiName, ids, job } = one.call;
    const inBin = job === undefined ? await inBinOf(org, objectApiName, ids) : new Set<string>();
    const yet = ids.filter((id) => !inBin.has(id.slice(0, 15)));
    if (yet.length > 0) left.push({ ...one, call: { ...one.call, ids: yet } });
  }
  return left;
}

/** Of `ids`, those in the recycle bin, by their first fifteen characters; none when it cannot be read. */
async function inBinOf(
  org: Pick<RemovalOrg, 'queryDeleted'>,
  objectApiName: string,
  ids: readonly string[],
): Promise<Set<string>> {
  const found = new Set<string>();
  const object = assertSoqlIdentifier(objectApiName);
  try {
    for (const list of idLists(ids, RECORDS_PER_CALL)) {
      const { records } = await org.queryDeleted(
        `SELECT Id FROM ${object} WHERE Id IN (${list}) AND IsDeleted = true`,
      );
      for (const { Id: id } of records as Array<{ Id?: unknown }>) {
        if (typeof id === 'string') found.add(id.slice(0, 15));
      }
    }
  } catch {
    // Counted as the org may still be deleting them, as before it was read.
  }
  return found;
}
