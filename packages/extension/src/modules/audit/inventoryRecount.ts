/**
 * A recount of what this machine says a run left in an org: the records it
 * names read in the org by their Ids, asked for, and never more requests than
 * its budget. What "In this org" offers, and `sandforge audit --left
 * --recount` runs: the inventory is this machine's word, and the org may have
 * changed since — records deleted by hand, a recycle bin purged, a run taken
 * back from a summary this machine does not see.
 *
 * Each record comes out:
 * - present: read, unchanged since the run ended;
 * - changed since: read, modified after the run ended — on the org's clock
 *   where the store kept when the org dated the run's writes, otherwise on this
 *   machine's, with the leeway a removal grants it (`CLOCK_LEEWAY_MS`) —, and
 *   later than the save that created it (`SAME_SAVE_MS`);
 * - not found: not read — deleted, or out of the sight of the user the
 *   recount reads as. No recycle bin is read.
 *
 * The rows go newest first; past the budget, what is left is "not
 * recounted". A row whose ids this machine does not keep — a run of `sandforge
 * users`, whose removal reads its users itself, a clone whose ids are in a
 * journal gone — is not recounted either. Counts alone come out.
 */

import type { InventoryObject } from '@sandforge/shared';
import { readRecordsById, RECORDS_PER_CALL, type OrgSession } from '../dataops/RecordRemoval.js';
import { CLOCK_LEEWAY_MS } from '../forge/ForgeRunRemoval.js';
import { SAME_SAVE_MS } from '../forge/sweepTies.js';
import type { HeldInventory, HeldRow } from './orgInventory.js';

/** The requests a recount sends when none is named: 10 000 records. */
export const RECOUNT_DEFAULT_REQUESTS = 50;

/**
 * The objects that keep no `LastModifiedDate`: an assignment, a membership.
 * Their records are read for whether they are there, never for a change.
 */
const NO_MODIFIED_DATE: ReadonlySet<string> = new Set([
  'PermissionSetAssignment',
  'GroupMember',
  'PermissionSetLicenseAssign',
]);

/** The dates an object's records keep: a share says when it last changed, never when it was made. */
function datesOf(objectApiName: string): string[] {
  if (NO_MODIFIED_DATE.has(objectApiName)) return [];
  return objectApiName.endsWith('Share')
    ? ['LastModifiedDate']
    : ['CreatedDate', 'LastModifiedDate'];
}

/** What a recount is told. */
export interface RecountOptions {
  /** The most requests it sends. */
  maxRequests: number;
  /**
   * The requests the org received for the recount so far, its connection
   * among them, where they are counted: the budget holds those. Its own
   * statements are counted otherwise.
   */
  sent?: () => number;
  now?: () => number;
}

/** The requests a recount of `held` would send with no budget: one per list of ids of an object. */
export function recountRequestsOf(held: Pick<HeldInventory, 'rows'>): number {
  return rowsOf(held.rows).reduce(
    (sum, row) =>
      sum +
      [...row.ids.values()].reduce((all, ids) => all + Math.ceil(ids.length / RECORDS_PER_CALL), 0),
    0,
  );
}

/** The rows a recount reads, an environment's runs in its place. */
function rowsOf(rows: readonly HeldRow[]): HeldRow[] {
  return rows.flatMap((row) => (row.runs ? rowsOf(row.runs) : [row]));
}

/** Whether a record read was modified after the run, as `until` says it ended. */
function changedSince(record: Record<string, unknown>, until: HeldRow['until']): boolean {
  const modified = Date.parse(
    typeof record['LastModifiedDate'] === 'string' ? record['LastModifiedDate'] : '',
  );
  if (until === undefined || !Number.isFinite(modified)) return false;
  const ended = Date.parse(until.at) + (until.clock === 'machine' ? CLOCK_LEEWAY_MS : 0);
  if (!Number.isFinite(ended) || modified <= ended) return false;
  // Created past the end this machine knows of, by a call that landed long
  // after it went: as old as its last change, nobody changed it.
  const created = Date.parse(
    typeof record['CreatedDate'] === 'string' ? record['CreatedDate'] : '',
  );
  return !(modified <= created + SAME_SAVE_MS);
}

/**
 * Read in the org the records the inventory says are left, within the
 * budget: each object's of each row, in lists of {@link RECORDS_PER_CALL}.
 * Rows only take a recount's counts; nothing else of the inventory changes.
 */
export async function recountInventory(
  held: HeldInventory,
  conn: Pick<OrgSession, 'query'>,
  options: RecountOptions,
): Promise<HeldInventory> {
  let asked = 0;
  /** What was sent: at least what was asked here. */
  const requests = (): number => Math.max(asked, options.sent?.() ?? 0);
  let stopped = false;
  const failed = new Set<string>();
  // Every query sent is a request of the budget, whatever it answered.
  const counted: Pick<OrgSession, 'query'> = {
    query: (soql) => {
      asked += 1;
      return conn.query(soql);
    },
  };

  const recountRow = async (row: HeldRow): Promise<HeldRow> => {
    if (row.runs) {
      const runs: HeldRow[] = [];
      for (const run of row.runs) runs.push(await recountRow(run));
      return { ...row, runs, objects: summedRecounts(row.objects, runs) };
    }
    const objects: InventoryObject[] = [];
    for (const object of row.objects) {
      const ids = row.ids.get(object.objectApiName) ?? [];
      if (ids.length === 0) {
        objects.push({ ...object, notRecounted: object.left });
        continue;
      }
      let present = 0;
      let changed = 0;
      let notFound = 0;
      let notRecounted = 0;
      for (let from = 0; from < ids.length; from += RECORDS_PER_CALL) {
        const list = ids.slice(from, from + RECORDS_PER_CALL);
        if (requests() >= options.maxRequests) {
          stopped = true;
          notRecounted += list.length;
          continue;
        }
        const fields = datesOf(object.objectApiName);
        let records: Array<Record<string, unknown>>;
        try {
          records = await readRecordsById(counted, object.objectApiName, fields, list);
        } catch {
          // The org's words are not said: they may quote what the query named.
          failed.add(object.objectApiName);
          notRecounted += list.length;
          continue;
        }
        const read = new Map(
          records.map((record) => [String(record['Id'] ?? '').slice(0, 15), record] as const),
        );
        for (const id of list) {
          const record = read.get(id.slice(0, 15));
          if (record === undefined) notFound += 1;
          else if (changedSince(record, row.until)) changed += 1;
          else present += 1;
        }
      }
      objects.push({
        ...object,
        present,
        ...(changed > 0 ? { changedSince: changed } : {}),
        ...(notFound > 0 ? { notFound } : {}),
        ...(notRecounted > 0 ? { notRecounted } : {}),
      });
    }
    return { ...row, objects };
  };

  const rows: HeldRow[] = [];
  for (const row of held.rows) rows.push(await recountRow(row));
  return {
    ...held,
    rows,
    recount: {
      requests: requests(),
      maxRequests: options.maxRequests,
      ...(stopped ? { stoppedByBudget: true as const } : {}),
      ...(failed.size > 0 ? { failedObjects: [...failed].sort() } : {}),
      at: new Date(options.now?.() ?? Date.now()).toISOString(),
    },
  };
}

/** An environment's objects, with what the recount of its runs found of each summed. */
function summedRecounts(
  objects: readonly InventoryObject[],
  runs: readonly HeldRow[],
): InventoryObject[] {
  const keys = ['present', 'changedSince', 'notFound', 'notRecounted'] as const;
  return objects.map((object) => {
    const sums: Partial<Record<(typeof keys)[number], number>> = {};
    for (const run of runs) {
      for (const one of run.objects) {
        if (one.objectApiName !== object.objectApiName) continue;
        for (const key of keys) {
          if (one[key] !== undefined) sums[key] = (sums[key] ?? 0) + (one[key] ?? 0);
        }
      }
    }
    // What the state alone counted, no run of it read: not recounted.
    const read = keys.reduce((sum, key) => sum + (sums[key] ?? 0), 0);
    if (read < object.left) sums.notRecounted = (sums.notRecounted ?? 0) + object.left - read;
    return { ...object, ...sums };
  });
}
