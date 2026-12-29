/**
 * What Salesforce wrote with the emails a rewind made again before it stopped,
 * left out of what the rewind deletes as it is taken up.
 *
 * Its relations and tasks came after the checkpoint, so the rewind plans them
 * as created since. The pass that makes the checkpoint's own takes them for
 * those (`emailsMadeAgain.ts`), and the deletes of that same pass, planned
 * before, sent them to the recycle bin. The pass after it reads the org again,
 * and deletes those that stand for nothing the checkpoint holds.
 */

import { EMAIL_RELATION } from '../../core/common/emailRelations.js';
import { EMAIL_MESSAGE, TASK } from '../../core/common/platformRecords.js';
import type { RunRecords } from '../forge/ForgeRunRemoval.js';
import { byIds } from './emailsMadeAgain.js';
import type { CheckpointFolder } from './OrgCheckpointStore.js';
import { allRowsOf, type PlatformRecordsOrg } from './rewindPlatformRecords.js';
import { Recreated, SnapshotIndex } from './snapshotIndex.js';
import { RecordKeySet, type IdSpool } from './spooledRunRecords.js';

/** The rewind taken up, as far as its emails are sought. */
export interface TakenUpInput {
  org: PlatformRecordsOrg;
  folder: CheckpointFolder;
  checkpoint: { snapshotId: string };
  /** What the pass makes again. */
  recreate: Pick<IdSpool, 'objects'>;
}

/** The Ids now of the emails of the checkpoint made again so far. */
async function emailsMadeBefore({ folder, checkpoint }: TakenUpInput): Promise<string[]> {
  const made = await Recreated.read(folder);
  if (made.empty) return [];
  try {
    const index = await SnapshotIndex.read(folder, checkpoint.snapshotId, EMAIL_MESSAGE, made);
    return [...index.madeAgain()];
  } catch {
    // The checkpoint holds no emails.
    return [];
  }
}

/** Of the records of `objectApiName` in `deletes`, those Salesforce may have written with `emails`. */
async function theirsIn(
  deletes: RunRecords,
  objectApiName: string,
  { org }: TakenUpInput,
  emails: readonly string[],
): Promise<RecordKeySet> {
  const theirs = new RecordKeySet();
  const of = new Set(emails.map((id) => id.slice(0, 15)));
  for await (const page of deletes.pages(objectApiName)) {
    let rows: Array<Record<string, unknown>>;
    try {
      rows = await byIds(allRowsOf(org), page, (list) =>
        objectApiName === TASK
          ? `SELECT Id FROM ${TASK} WHERE TaskSubtype = 'Email' AND Id IN (${list})`
          : `SELECT Id, EmailMessageId FROM ${EMAIL_RELATION} WHERE Id IN (${list})`,
      );
    } catch {
      // Which are Salesforce's could not be asked: none goes before the pass that may take it.
      rows = page.map((Id) => ({ Id, EmailMessageId: emails[0] }));
    }
    for (const row of rows) {
      if (objectApiName !== TASK && !of.has(String(row['EmailMessageId']).slice(0, 15))) continue;
      theirs.add(String(row['Id']));
    }
  }
  return theirs;
}

/**
 * `deletes`, without what Salesforce wrote with the emails made again before
 * this pass where the pass makes the checkpoint's own: `deletes` itself when
 * there is none, and nothing is read then for a rewind that made no email.
 */
export async function withoutTheirsOf(
  deletes: RunRecords,
  input: TakenUpInput,
): Promise<RunRecords> {
  const makes = new Set(input.recreate.objects.map(({ objectApiName }) => objectApiName));
  const sought = deletes.objects.filter(
    ({ objectApiName }) =>
      (objectApiName === EMAIL_RELATION || objectApiName === TASK) && makes.has(objectApiName),
  );
  if (sought.length === 0) return deletes;
  const emails = await emailsMadeBefore(input);
  if (emails.length === 0) return deletes;
  const theirs = new Map<string, RecordKeySet>();
  for (const { objectApiName } of sought) {
    const found = await theirsIn(deletes, objectApiName, input, emails);
    if (found.size > 0) theirs.set(objectApiName, found);
  }
  if (theirs.size === 0) return deletes;
  return {
    objects: deletes.objects
      .map(({ objectApiName, count }) => ({
        objectApiName,
        count: count - (theirs.get(objectApiName)?.size ?? 0),
      }))
      .filter(({ count }) => count > 0),
    pages: async function* (objectApiName) {
      const left = theirs.get(objectApiName);
      for await (const page of deletes.pages(objectApiName)) {
        const ids = left === undefined ? page : page.filter((id) => !left.has(id));
        if (ids.length > 0) yield ids;
      }
    },
    has: (key) => deletes.has(key) && ![...theirs.values()].some((left) => left.has(key)),
  };
}
