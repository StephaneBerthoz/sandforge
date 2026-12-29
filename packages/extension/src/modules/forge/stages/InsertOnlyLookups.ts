/**
 * The lookups only an insert sets — an opportunity's contact — of a row that
 * went in before the record it names: no update of the run fills them in. The
 * platform may, from another record of the clone, so the target is asked
 * which are empty still before any is said to be lost; and one it fills in so
 * is said with what does.
 */
import { isPrimaryContact } from '../../../core/common/platformRecords.js';
import type { ExecutionObjectError, ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import { heldInTheTarget } from './RetriedRows.js';

/**
 * Of the lookups owed as the last pass begins, all but those only an insert
 * sets that hold a value by now: the platform filled an opportunity's contact
 * in from the contact role the run wrote. One the target will not say it of
 * stays, as it stays one it does not show.
 *
 * @param written - Whether the record a lookup names is in the target: one
 *   that is not is the pass's to report, and is not asked about.
 */
export async function withoutThoseFilledInSince(
  org: { queryRecords: ForgeExecutorDeps['queryRecords']; targetOrgId: string },
  updates: PendingFkUpdate[],
  written: (sourceId: string) => boolean,
): Promise<PendingFkUpdate[]> {
  const byObject = new Map<string, PendingFkUpdate[]>();
  for (const update of updates) {
    if (!update.insertOnly || !written(update.sourceRefId)) continue;
    const of = byObject.get(update.objectApiName) ?? [];
    of.push(update);
    byObject.set(update.objectApiName, of);
  }
  if (byObject.size === 0) return updates;
  const filledIn = new Set<PendingFkUpdate>();
  for (const [objectApiName, owed] of byObject) {
    const { held } = await heldInTheTarget(
      org,
      objectApiName,
      owed.map(({ newId }) => newId),
      [...new Set(owed.map(({ fieldName }) => fieldName))],
    );
    for (const update of owed) {
      const value = held.get(update.newId.slice(0, 15))?.[update.fieldName];
      if (typeof value === 'string' && value !== '') filledIn.add(update);
    }
  }
  return updates.filter((update) => !filledIn.has(update));
}

/** What a dry run says of the lookups a retry finds empty and no update of it fills in. */
export function lookupsNoRetryFillsIn(
  objectApiName: string,
  owed: readonly PendingFkUpdate[],
): ExecutionObjectError {
  const fields = [...new Set(owed.map(({ fieldName }) => fieldName))];
  return {
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [
      {
        recordSummary: `${fields.join(', ')} (${owed.length} empty in the target)`,
        messages: [
          'Left empty by the run retried on records it wrote, and only an insert sets them: a ' +
            'retry leaves them empty.' +
            (fields.some((field) => isPrimaryContact(objectApiName, field))
              ? " The platform fills in an opportunity's contact from its primary contact role."
              : ''),
        ],
      },
    ],
  };
}
