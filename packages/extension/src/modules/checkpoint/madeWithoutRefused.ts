/**
 * Records a rewind makes again, each without the values the org no longer
 * takes.
 *
 * A record emptied from the recycle bin is inserted with the values the
 * checkpoint holds. One of them the org refuses — an email address of
 * Salesforce's own sample data, a picklist value deactivated since — left the
 * whole record deleted, and every record under it for want of it. Refused on
 * fields the org names, it is sent again without them, and says which.
 *
 * Never without a lookup, but its owner, which then is the user the rewind
 * writes as: a contact refused for the account it names would come back under
 * none. Nor for a value another record holds already (`DUPLICATE_VALUE`): that
 * record may be the very one to make again, imported anew since, and made
 * without the value that says so, there would be two of it.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { fieldsRefused, refusedWords } from '../../core/common/fieldsRefused.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { isRecordId } from '../dataops/RecordRemoval.js';
import {
  fieldsLeftWords,
  type FieldsLeft,
  type SyncRestoreOutcome,
} from '../sync/SyncRunRestore.js';
import { saveAnswersOf, type SaveAnswer } from './saveAnswers.js';
import { CHECKPOINT_VALUE_NOT_TAKEN } from './refusedValues.js';

/** One record's answer to its insert, with the values it was made without. */
export interface MadeAnswer extends SaveAnswer {
  leftOut?: FieldsLeft[];
  /**
   * What the call that sent it again without a value threw, once it may have
   * reached the org: made again now, the record could be there twice. Or what
   * a call threw after one that made others of the batch: the rewind keeps
   * those, then throws it.
   */
  lost?: Error;
}

type Row = Record<string, unknown>;

/** The errors of one record's answer, as the org gives them in a collection call. */
function errorsOf(answer: unknown): unknown[] {
  const errors = (answer as { errors?: unknown } | null | undefined)?.errors;
  return Array.isArray(errors) ? errors : [];
}

function isDuplicate(error: unknown): boolean {
  return (error as { statusCode?: unknown } | null)?.statusCode === 'DUPLICATE_VALUE';
}

/** Whether a value names another record, the owner's aside. */
function isLookup(field: string, value: unknown): boolean {
  return field.toLowerCase() !== 'ownerid' && isRecordId(value);
}

/**
 * Insert `records`, those refused on some of their fields again without them
 * until the org names no other, and give the answer of each, in their order.
 * One refused to the end keeps what the org first said of it. The rewind keeps
 * what the calls before a lost one made, then throws what it threw.
 *
 * @param create - Inserts records in one call; what it throws on the first is thrown.
 */
export async function madeWithoutRefused(
  create: (records: Row[]) => Promise<unknown>,
  records: readonly Row[],
): Promise<MadeAnswer[]> {
  const answers: MadeAnswer[] = [];
  let sent = records.map((record, place) => ({ record, place, leftOut: [] as FieldsLeft[] }));
  while (sent.length > 0) {
    let raw: unknown[];
    try {
      const answer = await create(sent.map(({ record }) => record));
      raw = Array.isArray(answer) ? answer : [answer];
    } catch (err: unknown) {
      if (answers.length === 0) throw err;
      // What the first call made is made, and is to be kept.
      const isLost = whatTheWriteLeft(err) === 'may-have-written';
      const lost = isLost ? { lost: err instanceof Error ? err : new Error(String(err)) } : {};
      for (const { place } of sent) answers[place] = { ...refusedAs(answers[place], err), ...lost };
      break;
    }
    const read = saveAnswersOf(raw);
    const again: typeof sent = [];
    sent.forEach(({ record, place, leftOut }, at) => {
      const answer = read[at] ?? { success: false };
      if (answer.success) {
        answers[place] = { ...answer, ...(leftOut.length > 0 ? { leftOut } : {}) };
        return;
      }
      answers[place] ??= answer;
      const errors = errorsOf(raw[at]);
      const fields = fieldsRefused(errors, record);
      if (fields.length === 0 || errors.some(isDuplicate)) return;
      if (fields.some((field) => isLookup(field, record[field]))) return;
      const without = Object.fromEntries(
        Object.entries(record).filter(([field]) => !fields.includes(field)),
      );
      const why = refusedWords(errors, record, fields);
      again.push({ record: without, place, leftOut: [...leftOut, { fields, why }] });
    });
    sent = again;
  }
  return answers;
}

function refusedAs(answer: MadeAnswer | undefined, err: unknown): MadeAnswer {
  const words = [answer?.error, extractErrorMessage(err)].filter((part) => part);
  return { success: false, error: words.join('; ') };
}

/** What a rewind says of a record made again without values the org no longer takes; none when it took them all. */
export function madeWithoutWords(
  objectApiName: string,
  answer: Pick<MadeAnswer, 'leftOut'>,
): string[] {
  return (answer.leftOut ?? []).map(
    ({ fields, why }) =>
      `${fields.map((field) => `${objectApiName}.${field}`).join(', ')}: ` +
      `${CHECKPOINT_VALUE_NOT_TAKEN} (${why}) — made again without it`,
  );
}

/** What a record was made again without, by the Id the org gave it, as a restore says it of one it gives back. */
export function madeAgainWithout(
  objectApiName: string,
  { id, leftOut }: Pick<MadeAnswer, 'id' | 'leftOut'>,
): SyncRestoreOutcome['without'] {
  if (id === undefined || leftOut === undefined) return undefined;
  const fields = leftOut.flatMap((left) => left.fields);
  const words = leftOut.map((left) => fieldsLeftWords(objectApiName, left));
  return new Map([[id, { fields, words }]]);
}
