/**
 * What comes back with the records a run deleted, once its removal takes them
 * out of the recycle bin: the records the org had deleted along with them,
 * whoever made them (`GoneAlong`), which the bin gives back with the one each
 * went with. The run's file names both.
 *
 * A task and the relation of a contact made by hand came back so with their
 * account. Neither the question of the removal nor what it said once done
 * told that anything else than the run's three records was to come back.
 */

import type { SyncCameAlong, SyncGoneAlong, SyncUndeleteObjectResult } from '@sandforge/shared';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { SyncRunKept } from './SyncRunCreations.js';

/** Records of an object the org deleted along with some a run deleted. */
export interface WentAlong {
  objectApiName: string;
  /** Each record, and the record of the run it went with. */
  rows: Array<{ id: string; under: string }>;
}

/** Records of an object, by id. */
interface Records {
  objectApiName: string;
  ids: string[];
}

/** The part of an id both of its forms share. */
const keyOf = (id: string): string => id.slice(0, 15);

/**
 * What the org gives back with `ids`, records a run deleted, per object: what
 * went with them, less what the run counts among its own, such as the
 * relation of a contact that never comes back.
 */
export function broughtBackWith(
  run: Pick<SyncRunKept, 'wentAlong' | 'deleted'>,
  ids: readonly string[],
): Records[] {
  if (!run.wentAlong || run.wentAlong.length === 0) return [];
  const back = new Set(ids.map(keyOf));
  const own = new Set((run.deleted ?? []).flatMap((object) => object.ids.map(keyOf)));
  return run.wentAlong.flatMap(({ objectApiName, rows }) => {
    const theirs = rows.filter(({ id, under }) => back.has(keyOf(under)) && !own.has(keyOf(id)));
    return theirs.length > 0 ? [{ objectApiName, ids: theirs.map(({ id }) => id) }] : [];
  });
}

/** Of {@link broughtBackWith}, how many records of each object. */
export const alongCounts = (along: readonly Records[]): SyncGoneAlong[] =>
  along.map(({ objectApiName, ids }) => ({ objectApiName, records: ids.length }));

/**
 * The results of an undelete, each with how many of what went along with its
 * records the org holds again, read once every record is back.
 *
 * @param plan - What was brought back, with what went along with it (`syncUndeletePlan`).
 */
export async function withWhatCameAlong(
  org: {
    query: (soql: string) => Promise<{ records: readonly unknown[] }>;
  },
  plan: ReadonlyArray<{ objectApiName: string; along?: readonly Records[] }>,
  results: readonly SyncUndeleteObjectResult[],
): Promise<SyncUndeleteObjectResult[]> {
  const told: SyncUndeleteObjectResult[] = [];
  for (const result of results) {
    const along = plan.find(({ objectApiName }) => objectApiName === result.objectApiName)?.along;
    // None of them is back, nor what went with them.
    if (!along || result.undeleted + result.alreadyBack === 0) {
      told.push(result);
      continue;
    }
    const cameAlong: SyncCameAlong[] = [];
    for (const { objectApiName, ids } of along) {
      const planned = ids.length;
      try {
        const back = new Set<string>();
        for (const list of idLists(ids)) {
          const { records } = await org.query(
            `SELECT Id FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${list})`,
          );
          for (const row of records as ReadonlyArray<{ Id?: unknown }>) {
            if (typeof row.Id === 'string') back.add(keyOf(row.Id));
          }
        }
        cameAlong.push({ objectApiName, planned, back: back.size });
      } catch (err: unknown) {
        cameAlong.push({ objectApiName, planned, back: 0, unread: extractErrorMessage(err) });
      }
    }
    told.push({ ...result, cameAlong });
  }
  return told;
}
