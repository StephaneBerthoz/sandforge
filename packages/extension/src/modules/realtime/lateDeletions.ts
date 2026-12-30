/**
 * What someone changed in the target once a Real-Time session had read a
 * record to delete it, and before the call that deletes it.
 *
 * The session reads the records some deletions name, settles by its strategy
 * those edited after the change, then deletes the others: an edit made between
 * the two went with its record, whatever the strategy. The org holds no delete
 * to a date, as it does an update (`updateUnlessChanged`). So each call of two
 * hundred at most, each time it goes, is preceded by a reading of when its
 * records were last edited, and one edited since the session read it is left
 * out: the deletion goes by the strategy again, as one the session read in
 * time does. The instant between that reading and the call remains; a record
 * deleted in it is in the recycle bin, which the removal of the session brings
 * it back from.
 *
 * The date alone tells, no value of a record to delete being read. The
 * platform dates a record anew as the session deletes what hangs from it (a
 * roll-up), by the user the session writes as: from the first call that
 * deleted, a change by that user is taken for one of those. So what a call may
 * date anew among the records still to be deleted ({@link datedAnewBy}) is read
 * before it too: the account someone had edited went once its case had. A date
 * the session's own write left hides the edit that write went over, which tells.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { Say } from '../../core/common/say.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { datedAnewBy, tiesOnce } from '../../core/removal/changesAhead.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { DestroyCall, JsforceResult } from '../sync/BulkDataWriter.js';
import { SESSION_TEXTS } from './sessionTexts.js';

/** Most records a query names. */
const IDS_PER_QUERY = 200;

/** What tells a change made since a record was read. */
export interface LateDeletionsDeps {
  query: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;
  /** When each record had last been edited as it was read, by Id: one without is deleted whatever changed. */
  readAt: ReadonlyMap<string, number>;
  /** All the session deletes in this send, by object: those of the call going and those after it. */
  wanted?: ReadonlyMap<string, readonly string[]>;
  /** What tells the records a delete dates anew: absent, all those still to go are read before each call. */
  describe?: (objectApiName: string) => Promise<unknown>;
  /** The user the session writes as; undefined when the target did not say. */
  user?: () => Promise<string | undefined>;
  /** When someone else last edited a record so dated, the session's own writes set aside (`OwnWriteLedger`). */
  editedByAnother?: (id: string, at: number) => number;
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
  /** What the calls deleted, by key. */
  private readonly gone = new Set<string>();
  private readonly tiesOf;

  constructor(private readonly deps: LateDeletionsDeps) {
    this.readAt = new Map([...deps.readAt].map(([id, at]) => [idKey(id), at]));
    this.tiesOf = tiesOnce(deps.describe);
  }

  /** When someone edited a record since it was read, in epoch milliseconds; undefined when nobody did. */
  editedAt(id: string): number | undefined {
    return this.since.get(idKey(id));
  }

  /** `destroy`, without the records someone edited since they were read, each answered as not deleted. */
  readonly over = (destroy: DestroyCall): DestroyCall => {
    return async (objectApiName, ids) => {
      const left = await this.toLeave(objectApiName, ids);
      const sent = ids.filter((id) => !left.has(id));
      if (sent.length === 0) return [...left.values()];
      let answers: JsforceResult[];
      try {
        answers = await destroy(objectApiName, sent);
      } catch (err: unknown) {
        this.deleted = true;
        throw err;
      }
      this.deleted ||= answers.some(({ success }) => success);
      sent.forEach((id, at) => answers[at]?.success && this.gone.add(idKey(id)));
      const answerOf = new Map(sent.map((id, at) => [id, answers[at]]));
      const all: JsforceResult[] = [];
      for (const id of ids) {
        const answer = left.get(id) ?? answerOf.get(id);
        // The org answered fewer than it was sent: those after are its own to tell.
        if (!answer) break;
        all.push(answer);
      }
      return all;
    };
  };

  /** Of `ids`, in their order, those not to delete, each with its answer. */
  private async toLeave(
    objectApiName: string,
    ids: readonly string[],
  ): Promise<Map<string, JsforceResult>> {
    /** Why nothing of the call goes, or nothing of what was read to be deleted unless edited. */
    let unread: { reason: string; all: boolean } | undefined;
    const failed = (all: boolean) => (err: unknown) => {
      const reason = this.deps.say(SESSION_TEXTS.unreadBeforeDeleted, {
        reason: extractErrorMessage(err),
      });
      unread = { reason, all };
    };
    await this.look(objectApiName, ids).catch(failed(false));
    // Sent without that reading, the call would hide what someone edited of them.
    if (!unread) await this.lookAhead(objectApiName, ids).catch(failed(true));
    const left = new Map<string, JsforceResult>();
    for (const id of ids) {
      if (this.since.has(idKey(id))) left.set(id, { success: false, errors: [] });
      else if (unread && (unread.all || this.readAt.has(idKey(id)))) {
        left.set(id, { success: false, errors: [{ message: unread.reason }] });
      }
    }
    return left;
  }

  /** Keep, of `ids`, those someone edited since they were read. */
  private async look(objectApiName: string, ids: readonly string[]): Promise<void> {
    const { user, editedByAnother } = this.deps;
    const asked = ids.filter((id) => this.readAt.has(idKey(id)) && !this.since.has(idKey(id)));
    const now = await this.stampsOf(objectApiName, asked);
    for (const id of asked) {
      const key = idKey(id);
      const { at, by } = now.get(key) ?? { at: 0 };
      const readAt = this.readAt.get(key) ?? 0;
      if (at <= readAt) continue;
      const session = by === undefined ? undefined : await user?.();
      const itsOwn = session !== undefined && by === idKey(session);
      if (itsOwn && this.deleted) continue;
      const another = session !== undefined && by !== undefined && !itsOwn;
      const edited = another ? at : (editedByAnother?.(id, at) ?? at);
      if (edited > readAt) this.since.set(key, edited);
    }
  }

  /** {@link look} at what the delete of `ids` may date anew among those still to go after them. */
  private async lookAhead(objectApiName: string, ids: readonly string[]): Promise<void> {
    const going = new Set(ids.map(idKey));
    const after = new Map(
      [...(this.deps.wanted ?? [])].map(([name, all]) => [
        name,
        all.filter((id) => !this.gone.has(idKey(id)) && !going.has(idKey(id))),
      ]),
    );
    const toGo = new Map(
      [...after].flatMap(([name, { length }]) => {
        const count = length + (name === objectApiName ? ids.length : 0);
        return count > 0 ? [[name, count] as const] : [];
      }),
    );
    const { through, byDate, naming } = await datedAnewBy(
      objectApiName,
      ids.length,
      toGo,
      this.tiesOf,
    );
    const names = [...through.map((to) => to.objectApiName), ...byDate];
    for (const name of new Set(naming ? [...names, objectApiName] : names)) {
      await this.look(name, after.get(name) ?? []);
    }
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
