/**
 * What the removal of a Sync run would do to the DataOps maskings left
 * stopped on its target, read before it writes anything: for its preview, the
 * lines the command line says before its first write, and the page's
 * confirmation.
 *
 * It gives back what the run wrote over and brings back what it deleted, a
 * contact with its account among them, and said once they were back that a
 * masking was to mask them again. Read here by the rule the removal gives
 * them back by: a record changed since the run, by that masking first of all,
 * is left as it is unless changed records are included. The org is asked
 * nothing where no masking has gone through an object of the run.
 */

import type { MaskingsAhead } from '@sandforge/shared';

import { maskingsAhead } from '../dataops/maskingsAhead.js';
import type { MaskingsTold } from '../dataops/maskingsTold.js';
import type { RowPutBack } from '../dataops/restoredRuns.js';
import { RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { runStartAheadOf, toGiveBackNow } from './SyncRunRemoval.js';
import type { BackupReader } from './SyncRunRestore.js';
import { syncUndeletePlan, type SyncRunKept, type SyncRunOverwritten } from './SyncRunCreations.js';
import { callOfRecord, runCallsNow } from './unansweredCalls.js';

/** What the removal is, as its preview and its confirmation know it. */
export interface RemovalToCome {
  run: SyncRunKept;
  org: RemovalOrg;
  /** Whether it takes the records changed since the run too. */
  includeChanged: boolean;
  /** What the run wrote over whose values from before are still kept. */
  givesBack: readonly SyncRunOverwritten[];
  /** Where those values are kept: read for the fields given back, every one taken for masked without it. */
  backups?: BackupReader | undefined;
  /** The user the run wrote as, when its summary or its file keeps it. */
  runUserId?: string | undefined;
}

/** A record by its first fifteen characters. */
const keyOf = (id: string): string => id.slice(0, 15);

/** Per record of the lists the run wrote over, the fields its values from before are kept of. */
async function fieldsKept(
  backups: BackupReader | undefined,
  lists: readonly SyncRunOverwritten[],
): Promise<Map<string, readonly string[]>> {
  const fields = new Map<string, readonly string[]>();
  // One array a set of fields, whatever the records: a run writes the same of each.
  const sets = new Map<string, readonly string[]>();
  for (const { objectApiName, backup } of lists) {
    const batches = await backups?.batches(backup, objectApiName, RECORDS_PER_CALL);
    for await (const batch of batches ?? []) {
      for (const { Id, ...values } of batch) {
        if (typeof Id !== 'string') continue;
        const names = [...new Set([...(fields.get(keyOf(Id)) ?? []), ...Object.keys(values)])];
        const set = sets.get(names.join()) ?? names;
        sets.set(names.join(), set);
        fields.set(keyOf(Id), set);
      }
    }
  }
  return fields;
}

/**
 * What the removal would do to the maskings left stopped on the run's
 * target; undefined when nothing. Never throws: what could not be read is in
 * its answer.
 */
export async function maskingsAheadOfRemoval(
  maskings: Pick<MaskingsTold, 'rehearsed'> | undefined,
  { run, org, includeChanged, givesBack, backups, runUserId }: RemovalToCome,
): Promise<MaskingsAhead | undefined> {
  // What the org may still be writing over, or deleting, is left to the next removal.
  let read: ReturnType<typeof runCallsNow<SyncRunKept>> | undefined;
  const now = (): NonNullable<typeof read> => (read ??= runCallsNow(run, org, { leaveOpen: true }));
  return maskingsAhead(maskings, {
    org,
    heldAt: run.startedAt,
    aheadMs: () => runStartAheadOf(run, org),
    bringsBack: async function* () {
      const plan = syncUndeletePlan(run);
      if (plan.length === 0) return;
      const running = callOfRecord((await now()).deleting);
      for (const { ids } of plan) {
        for (let at = 0; at < ids.length; at += RECORDS_PER_CALL) {
          yield ids.slice(at, at + RECORDS_PER_CALL).filter((id) => !running.has(keyOf(id)));
        }
      }
    },
    givesBack: async function* (through) {
      const back = givesBack.filter(({ objectApiName }) => through(objectApiName));
      if (back.length === 0) return;
      const { overwriting, overwrote, run: asNow } = await now();
      const running = callOfRecord(overwriting);
      const fields = await fieldsKept(backups, back);
      const given = toGiveBackNow(
        { run: asNow, org, includeChanged, ...(runUserId ? { runUserId } : {}) },
        back.map(({ objectApiName, ids }) => ({
          objectApiName,
          ids: ids.filter((id) => !running.has(keyOf(id))),
        })),
        overwrote,
      );
      for await (const { objectApiName, ids } of given) {
        const rows = ids.map((id): RowPutBack => {
          const kept = fields.get(keyOf(id));
          return { id, ...(kept ? { fields: kept } : {}) };
        });
        yield { objectApiName, rows };
      }
    },
  });
}
