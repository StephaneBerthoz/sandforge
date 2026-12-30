/**
 * Field history, the feed and an erasure in place: what they keep of the
 * fields an erasure overwrites for the person's records, said in its review,
 * and the lines and posts deleted once it has written, when its box was
 * ticked — as a masking says and deletes them (`maskingHistory`).
 */

import type { Connection } from 'jsforce';

import { mayHoldWhatWasSent } from '../../core/common/changedSinceSent.js';
import type { UpdatesWithoutPost } from '../../core/connection/updateWithoutPost.js';
import type { ObjectFieldDefinitions } from '../../core/precheck/fieldDefinitions.js';
import type { HistoryPurge } from './historyPurge.js';
import type { HistoryTarget } from './maskingHistory.js';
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

/** The describes of a connection, each object asked once; one refused is asked again. */
export function describedOnce(
  conn: Pick<Connection, 'describe'>,
): (objectApiName: string) => Promise<unknown> {
  const asked = new Map<string, Promise<unknown>>();
  return (objectApiName) => {
    const answer = asked.get(objectApiName) ?? conn.describe(objectApiName);
    asked.set(objectApiName, answer);
    answer.catch(() => asked.delete(objectApiName));
    return answer;
  };
}

/**
 * The session an erasure in place writes through, its updates those of
 * `updates`, which ask for no post in the feed of the records: what it
 * overwrites is said there otherwise.
 */
export function outOfFeedSession(
  session: OrgSession,
  updates: Pick<UpdatesWithoutPost, 'update'>,
): OrgSession {
  return {
    ...session,
    update: (name, records, condition) => updates.update(name, records, condition && { condition }),
  };
}

/** Whether a row of a write's answer says the org saved its record, or may have before someone changed it. */
export function savedRow(row: unknown): boolean {
  if (typeof row !== 'object' || row === null) return false;
  return (
    ('success' in row && row.success === true) ||
    ('errors' in row && mayHoldWhatWasSent(row.errors))
  );
}

/** Told of each record an erasure overwrote or deleted, by object. */
export type ErasedTold = Pick<HistoryPurge, 'add'>;

/**
 * The session an erasure writes through, each record the org saved, may have
 * saved, or deleted, told to `told`: what deletes the history of what was overwritten,
 * and what names the person elsewhere, goes by it.
 */
export function historyWrittenSession(
  session: OrgSession,
  told: readonly ErasedTold[],
): OrgSession {
  const tell = (objectApiName: string, answer: unknown, ids: readonly unknown[]): void => {
    const rows: unknown[] = Array.isArray(answer) ? answer : [answer];
    const done = rows.flatMap((row, at) => {
      const id = ids[at];
      return savedRow(row) && typeof id === 'string' ? [id] : [];
    });
    for (const one of told) one.add(objectApiName, done);
  };
  return {
    ...session,
    update: async (objectApiName, records, condition) => {
      const answer = await session.update(objectApiName, records, condition);
      tell(
        objectApiName,
        answer,
        records.map((record) => record.Id),
      );
      return answer;
    },
    destroy: async (objectApiName, ids) => {
      const answer = await session.destroy(objectApiName, ids);
      tell(objectApiName, answer, ids);
      return answer;
    },
  };
}
