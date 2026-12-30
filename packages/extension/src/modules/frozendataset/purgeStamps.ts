/**
 * What a reload's purge leaves on the records it writes to and does not
 * delete, kept with the load that created them.
 *
 * An order set to Draft for its delete then given its status back, or a
 * person account whose contact the purge deactivated — one record to the org,
 * which dates both when either is written —, or that counts what the purge
 * deleted, holds a date later than its load's. Read by that date alone, the
 * load's removal keeps it as changed since, and the next reload is refused
 * over it, nobody having touched it.
 *
 * What the purge does under a record signs it in the purge's name, and so
 * hides who had changed it a moment before: that is read before each of its
 * deletes and writes (`core/removal/unlessChanged.ts`), and a record someone
 * changed is not kept as one the purge alone dated.
 */

import type { LookBefore } from '../../core/removal/unlessChanged.js';
import type { OrgSession } from '../dataops/RecordRemoval.js';
import { updatesLanded, type UpdatesLanded } from '../forge/updatesSent.js';
import type { RunningCallsOrg } from '../sync/unansweredCalls.js';
import type { PreviousLoad } from './types.js';

/** What tells the records someone changed while a purge went. */
type SeenByThePurge = Partial<Pick<LookBefore, 'seenChanged'>>;

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** Reads some records of an object by id, with `fields`. */
type ReadRecords = (
  objectApiName: string,
  fields: readonly string[],
  ids: readonly string[],
) => Promise<Array<Record<string, unknown>>>;

/**
 * Whether a record, by its key, that the org dates `modified`, and says
 * `modifiedBy` modified last, is as its load left it.
 */
export type AsItsLoadLeft = (key: string, modified: number, modifiedBy: unknown) => boolean;

/**
 * By the date of its load's last write, or of what a removal or a reload left
 * on it since, that `datedBy` holds for each record; and, of a load killed as
 * it gave an order its status back or filled in a lookup, by what that update
 * left, read now of the org (`updatesLanded`). The org dates to the second: a
 * colleague's change in the one of that update shows by its user alone.
 *
 * @param updatedBy - The records of the loads with an update no answer came
 *   for, each with its load.
 * @param aheadMs - How far the org's clock stands ahead, asked only for those.
 * @param user - Whom the reload writes as: a load that does not say whom it
 *   wrote as is taken to have written as the same.
 */
export async function asTheirLoadsLeft(
  datedBy: ReadonlyMap<string, number>,
  updatedBy: ReadonlyMap<string, PreviousLoad>,
  org: Pick<OrgSession, 'query'> & RunningCallsOrg,
  aheadMs: () => Promise<number>,
  user: () => Promise<string | undefined>,
): Promise<AsItsLoadLeft> {
  const loads = new Set(updatedBy.values());
  const landed = new Map<PreviousLoad, { as?: string; wrote?: UpdatesLanded }>();
  const ahead = loads.size > 0 ? await aheadMs() : Number.NaN;
  for (const load of loads) {
    const parts = [{ sent: load.updatesSent, aheadMs: ahead }];
    const as = load.runUserId ?? (await user());
    const wrote = await updatesLanded(org, org.ingestJobs, parts, async () => as);
    landed.set(load, { ...(as ? { as: recordKey(as) } : {}), ...(wrote ? { wrote } : {}) });
  }
  return (key, modified, modifiedBy) => {
    if (modified <= (datedBy.get(key) ?? Number.NaN)) return true;
    const load = updatedBy.get(key);
    const { as, wrote } = (load && landed.get(load)) ?? {};
    return (
      wrote?.left(key, modified) === true &&
      typeof modifiedBy === 'string' &&
      recordKey(modifiedBy) === as
    );
  };
}

/**
 * Of `ids`, those still as their load left them (`asLeft`), each with its
 * `LastModifiedDate`. None when they cannot be read, or are not dated:
 * nothing tells then what someone changed.
 */
export async function asTheirLoadLeft(
  read: ReadRecords,
  objectApiName: string,
  ids: readonly string[],
  asLeft: AsItsLoadLeft,
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  try {
    const rows = await read(objectApiName, ['LastModifiedDate', 'LastModifiedById'], ids);
    return new Map(
      rows.flatMap(({ Id, LastModifiedDate, LastModifiedById }): Array<[string, string]> =>
        typeof Id === 'string' &&
        typeof LastModifiedDate === 'string' &&
        asLeft(recordKey(Id), Date.parse(LastModifiedDate), LastModifiedById)
          ? [[Id, LastModifiedDate]]
          : [],
      ),
    );
  } catch {
    return new Map();
  }
}

/**
 * The `LastModifiedDate` of each of `ids`, by its id, that `user`, by its
 * key, modified last: whom the purge writes as. One someone else modified
 * last is left out, however soon after the purge: read by its date alone, an
 * edit that came between the two was kept as the purge's doing, and the
 * load's removal deleted the record it was made on. One `look` saw someone
 * change is left out too, what the purge did under it having signed it since.
 * None when they cannot be read: the removal then reads them as changed since
 * the load, and keeps them unless asked to take those too.
 */
export async function stampsLeft(
  read: ReadRecords,
  objectApiName: string,
  ids: readonly string[],
  user: string | undefined,
  look?: SeenByThePurge,
): Promise<Record<string, string>> {
  if (ids.length === 0 || user === undefined) return {};
  try {
    const seen = await look?.seenChanged?.(objectApiName, ids);
    const rows = await read(objectApiName, ['LastModifiedDate', 'LastModifiedById'], ids);
    return Object.fromEntries(
      rows.flatMap(({ Id, LastModifiedDate, LastModifiedById }) =>
        typeof Id === 'string' &&
        typeof LastModifiedDate === 'string' &&
        typeof LastModifiedById === 'string' &&
        recordKey(LastModifiedById) === user &&
        seen?.has(recordKey(Id)) !== true
          ? [[Id, LastModifiedDate]]
          : [],
      ),
    );
  } catch {
    return {};
  }
}

/** Keep `stamps` with the loads that created the records they name; unkept when the file refuses. */
export async function keepStamps(
  store: { recordStamps(stamps: Readonly<Record<string, string>>): Promise<boolean> },
  stamps: Readonly<Record<string, string>>,
): Promise<void> {
  if (Object.keys(stamps).length === 0) return;
  try {
    await store.recordStamps(stamps);
  } catch {
    // As unread: the removal reads them as changed since the load.
  }
}

/**
 * Keep with their loads the dates a purge left on the records of `before`,
 * which {@link asTheirLoadLeft} read as it began: those it moved, whatever
 * moved them, once its last delete is through or it stopped.
 */
export async function keepDatesMoved(
  store: Parameters<typeof keepStamps>[0],
  read: ReadRecords,
  objectApiName: string,
  before: ReadonlyMap<string, string>,
  user: () => Promise<string | undefined>,
  look?: SeenByThePurge,
): Promise<void> {
  if (before.size === 0) return;
  const left = await stampsLeft(read, objectApiName, [...before.keys()], await user(), look);
  const moved = Object.entries(left).filter(([id, date]) => date !== before.get(id));
  await keepStamps(store, Object.fromEntries(moved));
}
