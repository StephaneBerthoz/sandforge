/**
 * What a run keeps in its journal of the calls that write its records, and
 * what its summary says of the records a job wrote under no row.
 */

import type { ForgeExecutionResult } from '@sandforge/shared';
import { externalIdKey, fingerprintFields, jobRowKeys, rowFingerprint } from './ForgeInFlight.js';
import type { ForgeRunStore } from './ForgeRunStore.js';
import type { InsertCallJournal } from './stages/BatchWriter.js';
import { platformPostsIn } from './sweepPlatformRows.js';

/**
 * Where a node's insert calls are kept in the run's journal: each before it
 * goes, its rows' source ids, the fingerprints of what it writes and the
 * lookups each goes in without (`ForgeRunStore.sent`), and its answer once
 * counted. A row without a source id is kept under none, and looked for by
 * no one. An upsert call is kept with the external id it matches by, and
 * each row with the fingerprint of that id's value (`externalIdKey`). The
 * parents an expansion copies (`OrphanExpander`) and the files (`copyFiles`)
 * are kept here too. An insert sent as a Bulk API job keeps, per row, what the
 * job's results find it by (`jobRowKeys`), and one of feed items the types of
 * its rows the platform writes too (`platformPostsIn`). Exported so that the
 * stages' tests keep their calls as a run does.
 */
export function insertCallsIn(store: ForgeRunStore): InsertCallJournal {
  return {
    sending: (objectApiName, rows, upsertField, asJob) => {
      const payloads = rows.map(({ payload }) => payload);
      const fields = fingerprintFields(payloads);
      const key = store.printKey();
      const jobKeys = asJob === true && upsertField === undefined ? jobRowKeys(payloads, key) : [];
      return store.sent(
        objectApiName,
        fields,
        rows.flatMap(({ sourceId, payload, owes }, i) =>
          sourceId === undefined
            ? []
            : [
                {
                  sourceId,
                  fingerprint: rowFingerprint(payload, fields, key),
                  owes,
                  // An upsert's row is told by the value it matches on.
                  ...(upsertField !== undefined
                    ? { externalKey: externalIdKey(payload, upsertField, key) }
                    : {}),
                  ...(jobKeys[i] !== undefined ? { jobKey: jobKeys[i] } : {}),
                },
              ],
        ),
        new Date(),
        upsertField,
        platformPostsIn(objectApiName, payloads),
      );
    },
    through: (callId, send) => store.through(callId, send),
    answered: (callId) => store.answered(callId),
    // A call sent as a Bulk API job: its id, read back by a run taken up, and
    // the records it wrote that no row was matched to, removed with the run's.
    opened: (callId, jobId) => store.jobOpened(callId, jobId),
    unattributed: (objectApiName, targetIds) => store.createdUnattributed(objectApiName, targetIds),
  };
}

/**
 * What a run's summary says of the records a Bulk API job of it wrote that no
 * row was matched to: by id, or counted for a run whose ids stay in its
 * journal. Its rows count failed, which may have been written; the records
 * are the run's, and its removal takes them.
 */
export type UnattributedSaid = Pick<ForgeExecutionResult, 'unattributed' | 'unattributedCount'>;

/** Those of the part `store` writes, by id; nothing when there are none. */
export function unattributedOf(store: ForgeRunStore | undefined): UnattributedSaid {
  const unattributed = store?.unattributed() ?? [];
  return unattributed.length > 0 ? { unattributed } : {};
}

/**
 * Those of the part `store` writes, counted, and by id once the disk refused
 * lines of its journal, which may be theirs; nothing when there are none.
 */
export function unattributedCountOf(store: ForgeRunStore | undefined): UnattributedSaid {
  const unattributed = store?.unattributed() ?? [];
  return unattributed.length > 0
    ? {
        ...(store?.unwritten !== undefined ? { unattributed } : {}),
        unattributedCount: unattributed.map(({ objectApiName, ids }) => ({
          objectApiName,
          count: ids.length,
        })),
      }
    : {};
}
