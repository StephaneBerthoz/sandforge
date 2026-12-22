/**
 * The rows the run a retry retries wrote, as the target holds them now.
 *
 * What that run was to write on them after their insert — the lookups its
 * second pass fills in, the status an order gets back — it may have been
 * refused, or have stopped before. The ids it left say nothing of it: only
 * the target does.
 */
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { readRecordsById, RECORDS_PER_CALL } from '../../dataops/RecordRemoval.js';
import type { ExecutionObjectError, ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { PendingFkUpdate } from './BatchWriter.js';

/** What the target says of some of its records. */
export interface HeldInTheTarget {
  /** Of each record it holds, the fields asked, by the first 15 characters of its id. */
  held: Map<string, Record<string, unknown>>;
  /** The records it was asked and never answered for: they may be anything. */
  unread: Set<string>;
  /** Why it did not answer. */
  why?: string;
}

/** Two ids of one record are the same whichever length they are written in. */
const keyOf = (id: string): string => id.slice(0, 15);

/**
 * Read `fields` of the records `ids` of the target, a call every
 * {@link RECORDS_PER_CALL}. The first call it does not answer ends the read:
 * the records of the calls after it are unread too.
 */
export async function heldInTheTarget(
  org: { queryRecords: ForgeExecutorDeps['queryRecords']; targetOrgId: string },
  objectApiName: string,
  ids: readonly string[],
  fields: readonly string[],
): Promise<HeldInTheTarget> {
  const conn = {
    query: async (soql: string) => {
      const records = await org.queryRecords(org.targetOrgId, soql);
      return { totalSize: records.length, records };
    },
  };
  const held = new Map<string, Record<string, unknown>>();
  const byKey = new Map<string, string>();
  for (const id of ids) if (!byKey.has(keyOf(id))) byKey.set(keyOf(id), id);
  const asked = [...byKey.values()];
  for (let at = 0; at < asked.length; at += RECORDS_PER_CALL) {
    try {
      const page = asked.slice(at, at + RECORDS_PER_CALL);
      for (const row of await readRecordsById(conn, objectApiName, fields, page)) {
        if (typeof row['Id'] === 'string') held.set(keyOf(row['Id']), row);
      }
    } catch (err) {
      return { held, unread: new Set(asked.slice(at).map(keyOf)), why: extractErrorMessage(err) };
    }
  }
  return { held, unread: new Set() };
}

/** Of the lookups a retry may owe, those to fill in, and what the target would not say. */
export interface LookupsToFillIn {
  owed: PendingFkUpdate[];
  /** The report of the lookups the target would not say were empty; none when it answered. */
  unread?: ExecutionObjectError;
}

/**
 * Of `lookups`, on rows the run retried wrote, the ones still empty in the
 * target.
 *
 * One that holds a value is left as it is: the run retried filled it in, or
 * someone did since. One the target will not say is empty is left too, and
 * reported — filled in unseen, it could write over what someone typed. A row
 * the target no longer shows is owed only a lookup the run retried never had
 * the record of (`neverWritten`): the refusal of its update says why.
 */
export async function lookupsStillEmpty(
  org: { queryRecords: ForgeExecutorDeps['queryRecords']; targetOrgId: string },
  objectApiName: string,
  lookups: readonly PendingFkUpdate[],
  neverWritten: (sourceId: string) => boolean,
): Promise<LookupsToFillIn> {
  if (lookups.length === 0) return { owed: [] };
  const { held, unread, why } = await heldInTheTarget(
    org,
    objectApiName,
    lookups.map(({ newId }) => newId),
    [...new Set(lookups.map(({ fieldName }) => fieldName))],
  );
  const notSaid = lookups.filter(({ newId }) => unread.has(keyOf(newId)));
  const owed = lookups.filter(({ newId, fieldName, sourceRefId }) => {
    const key = keyOf(newId);
    if (unread.has(key)) return false;
    const row = held.get(key);
    if (!row) return neverWritten(sourceRefId);
    return row[fieldName] === null || row[fieldName] === undefined || row[fieldName] === '';
  });
  if (notSaid.length === 0) return { owed };
  return {
    owed,
    unread: {
      // The second pass's: what it counts are lookups that may be empty, on
      // records the target holds. A retry of this run looks at them again.
      objectApiName: '__pass2__',
      stage: 'query',
      failedCount: notSaid.length,
      attemptedCount: lookups.length,
      samples: [
        {
          recordSummary: `${objectApiName}: ${notSaid.length} lookup${notSaid.length === 1 ? '' : 's'} not looked at`,
          messages: [
            `The target did not say which lookups the run retried left empty (${why ?? 'no reason given'}): ` +
              'none of these was filled in. Retry once it answers.',
          ],
        },
      ],
    },
  };
}

/** What a dry run says of the lookups a retry would fill in on rows already in the target. */
export function lookupsToFillInNote(objectApiName: string, count: number): ExecutionObjectError {
  return {
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [
      {
        recordSummary: `${objectApiName} (${count} lookup${count === 1 ? '' : 's'} empty in the target)`,
        messages: [
          'Left empty by the run retried on records it wrote: a retry updates those records to fill them in.',
        ],
      },
    ],
  };
}
