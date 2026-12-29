/**
 * Field history and an erasure in place: what the history keeps of the
 * fields an erasure overwrites for the person's records, said in its review,
 * and the lines deleted once it has written, when its box was ticked — as a
 * masking says and deletes them (`maskingHistory`).
 */

import type { ObjectFieldDefinitions } from '../../core/precheck/fieldDefinitions.js';
import type { HistoryPurge, HistoryTarget } from './maskingHistory.js';
import type { OrgSession } from './RecordRemoval.js';
import type { PreparedErasure } from './SubjectErasure.js';

/**
 * The objects an erasure in place overwrites, as their history is read: the
 * fields it overwrites there, and the person's records. An object refused,
 * deleted rather than overwritten, or with nothing to overwrite is left out.
 */
export function erasureHistoryTargets(prepared: readonly PreparedErasure[]): HistoryTarget[] {
  return prepared.flatMap((object) => {
    if (object.plan.refused || object.ids || !object.erased || !object.records) return [];
    const fields = object.erased.map((e) => e.field.name);
    const ids = object.records.flatMap((r) => (typeof r.Id === 'string' ? [r.Id] : []));
    if (fields.length === 0 || ids.length === 0) return [];
    return [{ objectApiName: object.objectApiName, fields, records: { ids } }];
  });
}

/**
 * What `FieldDefinition` answered for the objects an erasure prepared, read
 * with their classification: the history read takes them as they are.
 */
export function erasureDefinitions(
  prepared: readonly PreparedErasure[],
): Map<string, ObjectFieldDefinitions> {
  return new Map(
    prepared.flatMap((object) =>
      object.definitions ? [[object.objectApiName, object.definitions] as const] : [],
    ),
  );
}

/** Whether a row of a write's answer says the org saved its record. */
function saved(row: unknown): boolean {
  return typeof row === 'object' && row !== null && 'success' in row && row.success === true;
}

/**
 * The session an erasure writes through, each record the org saved handed to
 * the purge of its history: only what was overwritten has its lines deleted.
 */
export function historyWrittenSession(
  session: OrgSession,
  purge: Pick<HistoryPurge, 'add'>,
): OrgSession {
  return {
    ...session,
    update: async (objectApiName, records, condition) => {
      const answer = await session.update(objectApiName, records, condition);
      const rows: unknown[] = Array.isArray(answer) ? answer : [answer];
      purge.add(
        objectApiName,
        rows.flatMap((row, at) => {
          const id = records[at]?.Id;
          return saved(row) && typeof id === 'string' ? [id] : [];
        }),
      );
      return answer;
    },
  };
}
