/**
 * What a resume of a masking run says of the rows it read back, and what it
 * holds to before it carries a run on.
 *
 * A resume reads back by Id the rows of the call the run it carries on
 * stopped during, whose answer never came (`DataOpsHandler`): a row that
 * holds what the call sent was masked by it, and is not written again. A
 * gate's run killed on its second call of 600 contacts was resumed: its dry
 * run said it would read back 200 rows, and its result said "400 records
 * processed", "masked 400" — nothing told that 200 of them, read back, held
 * what the call had sent and were never written by the resume. The dry run
 * now reads them as the resume does, and both say the same number.
 */

import { validateSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { sentValuesDigest, type UnconfirmedRow } from './MaskingCheckpointStore.js';

/** Rows read back by Id in one statement: as many as a call sends. */
const READ_BACK_BATCH = 200;

/** What a resume read back of one object, as its tally counts it. */
export interface ReadBackCount {
  /** Rows of the call in flight it asked the org for by Id, those deleted since included. */
  readBack?: number;
  /** Of those, the rows that held what the call had sent: done, and not written again. */
  alreadyMasked?: number;
}

/**
 * How many of the rows a call sent the org holds as the call sent them, read
 * by Id as a resume reads them back: null when the org would not read them,
 * or a name of the checkpoint would not go into a statement as it is.
 *
 * @param read - The org's rows for a statement, every page of them.
 * @param objectApiName - The object of the rows.
 * @param rows - The rows of the call, as a checkpoint keeps them: no value, a digest.
 */
export async function heldInOrg(
  read: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>,
  objectApiName: string,
  rows: readonly UnconfirmedRow[],
): Promise<number | null> {
  if (rows.length === 0) return 0;
  const fields = [...new Set(rows.flatMap((row) => row.fields))];
  if (!validateSoqlIdentifier(objectApiName) || !fields.every(validateSoqlIdentifier)) {
    return null;
  }
  let held = 0;
  try {
    for (let i = 0; i < rows.length; i += READ_BACK_BATCH) {
      const part = rows.slice(i, i + READ_BACK_BATCH);
      const found = await read(
        `SELECT Id, ${fields.join(', ')} FROM ${objectApiName} ` +
          `WHERE Id IN (${part.map((row) => `'${row.id}'`).join(', ')})`,
      );
      const byId = new Map(found.map((row) => [String(row.Id), row]));
      for (const sent of part) {
        const row = byId.get(sent.id);
        if (row !== undefined && sentValuesDigest(row, sent.fields) === sent.digest) held++;
      }
    }
  } catch {
    // A dry run says what it could not read; the resume reads them again itself.
    return null;
  }
  return held;
}

/**
 * Of a run that read back rows of a call in flight, how many of them held
 * what the call had sent, over every object: what its result carries under
 * `alreadyMasked`. Nothing for a run that read none back.
 */
export function alreadyMaskedOf(objects: readonly ReadBackCount[]): { alreadyMasked?: number } {
  if (!objects.some((o) => (o.readBack ?? 0) > 0)) return {};
  return { alreadyMasked: objects.reduce((sum, o) => sum + (o.alreadyMasked ?? 0), 0) };
}

/**
 * What a run's message says of the rows it read back, its space before it:
 * how many already held what the call had sent, or that none did. Nothing
 * for a run that read none back.
 */
export function alreadyMaskedSentence(objects: readonly ReadBackCount[]): string {
  const readBack = objects.reduce((sum, o) => sum + (o.readBack ?? 0), 0);
  if (readBack === 0) return '';
  const held = objects.reduce((sum, o) => sum + (o.alreadyMasked ?? 0), 0);
  return held === 0
    ? ` None of the ${readBack} record(s) read back by Id held what the call had sent.`
    : ` ${held} of the ${readBack} record(s) read back by Id already held what the call had ` +
        'sent, and were not written again.';
}
