/**
 * What someone changed in the target once a Real-Time session had read a
 * record to delete it, and before the call that deletes it.
 *
 * The session reads the records some deletions name, settles by its strategy
 * those edited after the change, then deletes the others: an edit made between
 * the two went with its record, whatever the strategy. The org holds no delete
 * to a date, as it does an update (`updateUnlessChanged`). So each call is
 * preceded by a reading of when its records were last edited, and one edited
 * since the session read it is left out: the deletion goes by the strategy
 * again, as one the session read in time does. The instant between that
 * reading and the call remains; a record deleted in it is in the recycle bin,
 * which the removal of the session brings it back from.
 *
 * The date alone tells, no value of a record to delete being read. The
 * platform dates a record anew as the session deletes what hangs from it (a
 * roll-up), by the user the session writes as: from the first call that
 * deleted, a change by that user is taken for one of those.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { Say } from '../../core/common/say.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import { WriteCancelledError } from '../sync/WriteCancelledError.js';
import { SESSION_TEXTS } from './sessionTexts.js';

/** Most records a query names. */
const IDS_PER_QUERY = 200;

/** Deletes records of an object: an outcome each, in their order. */
export type DeleteCall = (
  objectApiName: string,
  ids: readonly string[],
) => Promise<{ outcomes: OperationOutcome[]; notes: string[] }>;

/** What tells a change made since a record was read. */
export interface LateDeletionsDeps {
  query: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;
  /** When each record had last been edited as it was read, by Id: one without is deleted whatever changed. */
  readAt: ReadonlyMap<string, number>;
  /** The user the session writes as; undefined when the target did not say. */
  user?: () => Promise<string | undefined>;
  /** Whether the session's own write left a record so dated. */
  wrote?: (id: string, at: number) => boolean;
  say: Say;
}

/** When a record was last edited, and the key of who did. */
interface Stamp {
  at: number;
  by?: string;
}

/** A record by the first fifteen characters of its Id: the same, whichever length it is in. */
const idKey = (id: unknown): string => String(id).slice(0, 15);

/** See the module's comment. */
export class LateDeletions {
  private readonly readAt: ReadonlyMap<string, number>;
  private readonly since = new Map<string, number>();
  /** Whether a call deleted something, or may have. */
  private deleted = false;

  constructor(private readonly deps: LateDeletionsDeps) {
    this.readAt = new Map([...deps.readAt].map(([id, at]) => [idKey(id), at]));
  }

  /** When someone edited a record since it was read, in epoch milliseconds; undefined when nobody did. */
  editedAt(id: string): number | undefined {
    return this.since.get(idKey(id));
  }

  /** `write`, without the records someone edited since they were read, each answered as not deleted. */
  over(write: DeleteCall): DeleteCall {
    return async (objectApiName, ids) => {
      const left = await this.toLeave(objectApiName, ids);
      const sent = ids.filter((id) => !left.has(id));
      if (sent.length === 0) return { outcomes: [...left.values()], notes: [] };
      /** The answers in the order asked for, as far as `outcomes` goes. */
      const inOrder = (outcomes: readonly OperationOutcome[]): OperationOutcome[] => {
        const answers: OperationOutcome[] = [];
        let next = 0;
        for (const id of ids) {
          const kept = left.get(id);
          if (!kept && next === outcomes.length) break;
          answers.push(kept ?? outcomes[next++]);
        }
        return answers;
      };
      try {
        const { outcomes, notes } = await write(objectApiName, sent);
        this.deleted ||= outcomes.some(({ success }) => success);
        return { outcomes: inOrder(outcomes), notes };
      } catch (err: unknown) {
        this.deleted = true;
        if (err instanceof WriteCancelledError && err.written.length > 0) {
          throw new WriteCancelledError(objectApiName, inOrder(err.written), err.notes);
        }
        throw err;
      }
    };
  }

  /** Of `ids`, in their order, those not to delete, each with its answer. */
  private async toLeave(
    objectApiName: string,
    ids: readonly string[],
  ): Promise<Map<string, OperationOutcome>> {
    const { say, user, wrote } = this.deps;
    const asked = ids.filter((id) => this.readAt.has(idKey(id)) && !this.since.has(idKey(id)));
    let unread: string | undefined;
    try {
      const now = await this.stampsOf(objectApiName, asked);
      for (const id of asked) {
        const key = idKey(id);
        const { at, by } = now.get(key) ?? { at: 0 };
        if (at <= (this.readAt.get(key) ?? 0)) continue;
        const session = by === undefined ? undefined : await user?.();
        const itsOwn = session !== undefined && by === idKey(session);
        const another = session !== undefined && by !== undefined && !itsOwn;
        if ((itsOwn && this.deleted) || (!another && wrote?.(id, at))) continue;
        this.since.set(key, at);
      }
    } catch (err: unknown) {
      unread = say(SESSION_TEXTS.unreadBeforeDeleted, { reason: extractErrorMessage(err) });
    }
    const left = new Map<string, OperationOutcome>();
    for (const id of ids) {
      if (this.since.has(idKey(id))) left.set(id, { success: false, errors: [] });
      else if (unread !== undefined && this.readAt.has(idKey(id))) {
        left.set(id, { success: false, errors: [unread] });
      }
    }
    return left;
  }

  /** When each record was last edited, and by whom where the object says it. */
  private async stampsOf(
    objectApiName: string,
    ids: readonly string[],
  ): Promise<Map<string, Stamp>> {
    const object = assertSoqlIdentifier(objectApiName);
    const stamps = new Map<string, Stamp>();
    for (const list of idLists(ids, IDS_PER_QUERY)) {
      const read = (fields: string): Promise<ReadonlyArray<Record<string, unknown>>> =>
        this.deps.query(`SELECT Id, ${fields} FROM ${object} WHERE Id IN (${list})`);
      // Asked again without the user, for an object that holds none.
      const rows = await read('LastModifiedDate, LastModifiedById').catch(() =>
        read('LastModifiedDate'),
      );
      for (const row of rows) {
        const at = Date.parse(String(row['LastModifiedDate']));
        const by = row['LastModifiedById'];
        if (Number.isNaN(at)) continue;
        stamps.set(idKey(row['Id']), { at, ...(typeof by === 'string' ? { by: idKey(by) } : {}) });
      }
    }
    return stamps;
  }
}
