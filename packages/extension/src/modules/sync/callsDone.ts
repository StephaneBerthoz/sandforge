/**
 * The calls the runs before this one left without an answer, forgotten once
 * the org says it ran them.
 *
 * The removal of a run was killed during a delete, and the org went on with
 * it. The removal after it found the records gone, deleted the rest and ended
 * well; the note of the first one's call stayed (`callsOut.ts`), and a rewind
 * of the org was refused ten minutes for a call the org was through with. So
 * it was of a cleanup, of an erasure, and of an emptying killed as it set
 * orders back to Draft.
 *
 * A call of 200 records at most is run whole. So a call is over once each
 * record it names is as the call was to leave it: in the recycle bin for a
 * delete, back for an undelete, holding what an update sent. It is asked as a
 * run of the same kind begins, before it sends anything: afterwards, a record
 * found so could be its own doing, and the call still to come. One that names
 * no record, whose records are not all found so, or that the org does not
 * answer for, keeps its note.
 */

import { readColumnsApart } from '../../core/common/wideRead.js';
import { validateSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { holdsWhatWasSent, restoredRowOf } from '../dataops/MaskingCheckpointStore.js';
import { idLists, isRecordId, recordKeyOf } from '../dataops/RecordRemoval.js';
import { keyPrintedUnder, keyToPrintUnder } from '../forge/machinePrintKey.js';
import {
  callsLeftBy,
  namedRows,
  NAMED_AT_MOST,
  type CallGoing,
  type CallLeftOut,
  type CallingRun,
  type CallsOutOptions,
  type SentRow,
} from './callsOut.js';

/** What reads the records of a call, those in the recycle bin too. */
export interface ReadsCallsRecords {
  query(soql: string, options?: { scanAll?: boolean }): Promise<{ records: readonly unknown[] }>;
}

/**
 * What a note says of the records a call is sent: their ids, or, of rows it
 * writes, their ids with the fields and a digest of the values, never a value.
 * These are the ones people typed, given back: the digest is made under a key
 * the note does not hold (`restoredRowOf`).
 * Nothing when one of them cannot be named, or when they are too many for a
 * note: such a call is waited for ten minutes, or asked of the org by its job.
 */
export function namesOf(
  records: ReadonlyArray<string | Readonly<Record<string, unknown>>>,
): Pick<CallGoing, 'sent'> {
  if (records.length > NAMED_AT_MOST) return {};
  const key = records.some((record) => typeof record !== 'string') ? keyToPrintUnder() : undefined;
  const sent = records.flatMap((record): SentRow[] =>
    typeof record === 'string'
      ? isRecordId(record)
        ? namedRows([record])
        : []
      : restoredRowOf(record, key),
  );
  return sent.length === records.length ? { sent } : {};
}

/** Whether each record the call names is as it was to leave it. */
async function ranWhole(org: ReadsCallsRecords, call: CallLeftOut): Promise<boolean> {
  const { objectApiName, doing, rows, sent = [] } = call;
  // Named in part, what it did to the others is not known.
  if (sent.length === 0 || sent.length !== rows) return false;
  const fields = [...new Set(sent.flatMap((row) => row.fields))].sort();
  if (![objectApiName, ...fields].every(validateSoqlIdentifier)) return false;
  const found = new Map<string, Record<string, unknown>>();
  for (const list of idLists(sent.map(({ id }) => id))) {
    const soql =
      `SELECT ${['Id', 'IsDeleted', ...fields].join(', ')} FROM ${objectApiName} ` +
      `WHERE Id IN (${list})`;
    const read = await readColumnsApart(
      soql,
      async (statement) =>
        (await org.query(statement, { scanAll: true })).records as Array<Record<string, unknown>>,
    );
    for (const row of read) found.set(recordKeyOf(String(row['Id'])), row);
  }
  const key = doing === 'update' ? keyPrintedUnder() : undefined;
  return sent.every((one) => {
    const row = found.get(recordKeyOf(one.id));
    if (row === undefined) return false;
    if (doing === 'update') return holdsWhatWasSent(row, one, key);
    return (row['IsDeleted'] === true) === (doing === 'delete');
  });
}

/**
 * Forget the calls of the runs of one kind that wrote to an org before this
 * one and that the org ran whole: nothing waits for them any more. Nothing is
 * asked of the org when none is left, and a read that fails stops no run.
 *
 * @param org - The org, before this run sends it anything.
 * @param run - The org by its Organization Id, and the kind of the runs.
 * @param run.doing - Of their calls, those that do this alone.
 */
export async function forgetCallsDone(
  org: ReadsCallsRecords,
  run: Pick<CallingRun, 'orgId' | 'by'> & { doing?: CallGoing['doing'] },
  options?: CallsOutOptions,
): Promise<void> {
  let left: CallLeftOut[];
  try {
    left = callsLeftBy(run.orgId, run.by, options);
  } catch {
    // The notes do not read: what waits for them says so.
    return;
  }
  for (const call of left) {
    // A job is asked of the org by its id.
    if (call.job !== undefined || (run.doing !== undefined && call.doing !== run.doing)) continue;
    if (await ranWhole(org, call).catch(() => false)) call.answered();
  }
}
