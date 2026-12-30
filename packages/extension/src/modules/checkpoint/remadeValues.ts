/**
 * The values a rewind gives the records it made again once what they wait for
 * is made too: the status of an order made as a draft, a lookup to a record
 * made after it, what the checkpoint holds of a record the platform wrote
 * itself with its parent.
 *
 * They are in the org from the moment they are made, and the rest of the pass
 * goes on meanwhile: someone can give one a value of theirs before it gets its
 * own. So each is read right before it is written, and the write is held to
 * that read (`updateUnlessChanged`): the value someone gave stays.
 */

import { mayHoldWhatWasSent } from '../../core/common/changedSinceSent.js';
import { toSaveOutcome, type SaveOutcome } from '../../core/common/existingRecordMatch.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { OrgClock } from '../../core/common/orgClock.js';
import { TASK } from '../../core/common/platformRecords.js';
import {
  CHANGED_EACH_TIME,
  readFrom,
  updateUnlessChanged,
  type RecordRead,
  type UpdateOutcome,
  type WriteCondition,
} from '../../core/common/updateUnlessChanged.js';
import { readRecordsById, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import type { OrgRow } from './compositeQueries.js';
import { saveAnswersOf } from './saveAnswers.js';

/** What the give-back needs of the org: a read by Ids, and a collection update. */
export interface RemadeValuesOrg {
  query(soql: string): Promise<{ totalSize: number; records: unknown[] }>;
  update(
    objectApiName: string,
    records: Array<Record<string, unknown>>,
    condition?: WriteCondition,
  ): Promise<unknown>;
}

/** The values a record made again waits for. */
export interface OwedValues {
  id: string;
  values: Readonly<Record<string, unknown>>;
  /**
   * What the rewind left in those fields until then: anything else there is
   * someone's, or a flow's, and stays. Absent for a record the platform wrote,
   * which holds what the org's own rules put there: whoever changed it last
   * tells then, its record made by the rewind's own user.
   */
  left?: Readonly<Record<string, unknown>>;
}

/** What is given, and how a record not given it is said. */
const SAID = {
  status: {
    refused: 'Made again as a draft, but its status was refused: ',
    kept:
      'Made again as a draft, then given another status, by someone or by the org’s automation, ' +
      'before the rewind gave it its own: left as it is now.',
    unsure:
      'Made again as a draft, but the answer to the update that gave it its status was lost, and ' +
      'it was changed since: a draft now, it was left so. Give it its status if it is to have it.',
  },
  lookup: {
    refused: 'Made again, but a lookup to a record made after it was refused: ',
    kept:
      'Made again, then a lookup to a record made after it filled in with another, by someone or ' +
      'by the org’s automation, before the rewind filled it in: left as it is now.',
    unsure:
      'Made again, but the answer to the update that filled in its lookup to a record made after ' +
      'it was lost, and it was changed since: empty now, the lookup was left so. Fill it in if it ' +
      'is to have one.',
  },
  platform: {
    refused: '',
    kept:
      'Written by the platform with the record it hangs from, then changed by someone before the ' +
      'rewind gave it the checkpoint’s values: left as it is now.',
    // Told by who changed it last: always kept.
    unsure: '',
  },
} as const;

/**
 * Why a record is left as it is: it holds the values already, or another's;
 * or what the rewind left there, but the answer to its update was lost and
 * someone changed it since: the values may have gone in and been taken out.
 */
type LeftAs = 'given' | 'another' | 'unsure';

const NO_ANSWER = 'the org gave no answer for it.';

/** The fields that say who made a record, and who changed it last. */
const WHO = ['CreatedById', 'LastModifiedById'] as const;

/** Whether `row` holds what `owed` is to give it already. */
function holdsThem({ values }: OwedValues, row: OrgRow): boolean {
  return Object.entries(values).every(([field, value]) => row[field] === value);
}

/** Whether what `row` holds is someone's, since the rewind made it. */
function changedSince({ left }: OwedValues, row: OrgRow): boolean {
  if (left === undefined) return row.LastModifiedById !== row.CreatedById;
  return Object.entries(left).some(([field, value]) => (row[field] ?? null) !== value);
}

/**
 * Give the records of `owed` their values, 200 an update, but for one that
 * holds someone's by then.
 *
 * @param clock - The org's clock, asked once for a rewind.
 * @returns Of each of `owed`, in its order, why it was not given them;
 *   undefined of one that holds them now.
 * @throws What an update threw that never answered.
 */
export async function giveOwedValues(
  org: RemadeValuesOrg,
  objectApiName: string,
  kind: keyof typeof SAID,
  owed: readonly OwedValues[],
  clock: OrgClock,
): Promise<Array<string | undefined>> {
  const said: Array<string | undefined> = [];
  const { refused, kept, unsure } = SAID[kind];
  for (let at = 0; at < owed.length; at += RECORDS_PER_CALL) {
    const batch = owed.slice(at, at + RECORDS_PER_CALL);
    const outcomes = await updateAsTheyStand(org, objectApiName, batch, clock);
    for (const one of batch) {
      const outcome = outcomes.get(one);
      if (outcome === undefined) said.push(`${refused}${NO_ANSWER}`);
      else if ('failed' in outcome) throw outcome.failed;
      else if ('theirs' in outcome) {
        said.push({ given: undefined, another: kept, unsure }[outcome.theirs]);
      } else if ('changing' in outcome) said.push(`${refused}${CHANGED_EACH_TIME}`);
      else if ('unread' in outcome) {
        said.push(
          `${refused}not written, its values not read: ${extractErrorMessage(outcome.unread)}`,
        );
      } else {
        const [answer] = saveAnswersOf(outcome.answer);
        said.push(answer.success ? undefined : `${refused}${answer.error ?? NO_ANSWER}`);
      }
    }
  }
  return said;
}

/** One update of `batch`, 200 records at most, each left where it holds someone's values by then. */
function updateAsTheyStand(
  org: RemadeValuesOrg,
  objectApiName: string,
  batch: readonly OwedValues[],
  clock: OrgClock,
): Promise<Map<OwedValues, UpdateOutcome<unknown, LeftAs>>> {
  /** The records an update may have reached before someone changed them, its answer lost. */
  const mayHold = new Set<OwedValues>();
  return updateUnlessChanged<OwedValues, unknown, LeftAs>({
    rows: batch,
    clock,
    givesBack: true,
    readAgain: (rows, told) =>
      readFrom(() => standing(org, objectApiName, rows, { mayHold, told })),
    send: async (rows, condition) => {
      const answer = await org.update(
        objectApiName,
        rows.map(({ id, values }) => ({ ...values, Id: id })),
        condition,
      );
      const answers: unknown[] = Array.isArray(answer) ? answer : [answer];
      rows.forEach((row, at) => {
        if (mayHoldWhatWasSent((answers[at] as { errors?: unknown } | undefined)?.errors)) {
          mayHold.add(row);
        }
      });
      return answers;
    },
  });
}

/**
 * One update of tasks Salesforce wrote with an email made again, 200 at most,
 * each left as it is once someone changed it: the org's answer to each, or why
 * it was not given its values.
 */
export async function giveTasksAsTheyStand(
  org: RemadeValuesOrg,
  records: ReadonlyArray<Readonly<Record<string, unknown>>>,
  clock: OrgClock,
): Promise<SaveOutcome[]> {
  const batch = records.map(({ Id, ...values }): OwedValues => ({ id: String(Id), values }));
  const outcomes = await updateAsTheyStand(org, TASK, batch, clock);
  const refusedWith = (error: string): SaveOutcome => ({
    id: '',
    success: false,
    errors: [error],
    errorDetails: [],
  });
  return batch.map((one) => {
    const outcome = outcomes.get(one);
    if (outcome === undefined) return refusedWith(NO_ANSWER);
    if ('failed' in outcome) throw outcome.failed;
    if ('theirs' in outcome) {
      return refusedWith(
        'changed by someone before the rewind gave it the checkpoint’s values, left as it is now',
      );
    }
    if ('changing' in outcome) return refusedWith(CHANGED_EACH_TIME);
    if ('unread' in outcome) {
      return refusedWith(
        `not written, its values not read: ${extractErrorMessage(outcome.unread)}`,
      );
    }
    return toSaveOutcome(outcome.answer, TASK);
  });
}

/**
 * What each of `rows` holds now in the fields it is owed: see
 * {@link OwedValues.left}. One told by who changed it last is someone's too
 * when the connection says so of `told`, changed while its update waited.
 */
async function standing(
  org: RemadeValuesOrg,
  objectApiName: string,
  rows: readonly OwedValues[],
  { mayHold, told }: Record<'mayHold' | 'told', ReadonlySet<OwedValues>>,
): Promise<Map<OwedValues, RecordRead<LeftAs>>> {
  const fields = new Set<string>(['LastModifiedDate']);
  for (const { values, left } of rows) {
    for (const field of left === undefined ? WHO : Object.keys(values)) fields.add(field);
  }
  const byKey = new Map(rows.map((row) => [row.id.slice(0, 15), row]));
  const read = await readRecordsById(
    org,
    objectApiName,
    [...fields],
    rows.map(({ id }) => id),
  );
  return new Map(
    read.flatMap((row): Array<[OwedValues, RecordRead<LeftAs>]> => {
      const one = typeof row.Id === 'string' ? byKey.get(row.Id.slice(0, 15)) : undefined;
      if (!one) return [];
      const at = Date.parse(String(row.LastModifiedDate));
      if (one.left !== undefined && holdsThem(one, row)) return [[one, { at, theirs: 'given' }]];
      const theirs = changedSince(one, row) || (one.left === undefined && told.has(one));
      if (theirs) return [[one, { at, theirs: 'another' }]];
      return [[one, mayHold.has(one) ? { at, theirs: 'unsure' } : { at }]];
    }),
  );
}
