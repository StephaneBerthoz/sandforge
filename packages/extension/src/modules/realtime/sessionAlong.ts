/**
 * What the target deletes along with the records a Real-Time session deletes
 * there, whoever made it, as a delta run counts it (`GoneAlong`): a task and
 * the relation of a contact made by hand went with an account the source had
 * deleted, and nothing of the session named them.
 *
 * It is read right before each delete, and added up for as long as the
 * session lasts: its notes say it whole each time.
 */

import type { SyncGoneAlong } from '@sandforge/shared';
import type { Say } from '../../core/common/say.js';
import { GoneAlong, type WorkedObjects } from '../sync/goneAlong.js';
import { targetWriteFieldsOf } from '../sync/targetWriteFields.js';
import type { OrgReader } from './RealtimeApplier.js';
import { SESSION_TEXTS } from './sessionTexts.js';

/** What the target would delete along with a record held for a decision. */
export interface HeldAlong {
  /** Per object, how many. Absent when none. */
  goesAlong?: SyncGoneAlong[];
  /** Why it could not all be read: more may go. Absent when it was. */
  goesAlongUnread?: string;
}

/** The records of an object the session deleted, and what went with them. */
interface Taken {
  deleted: number;
  along: Map<string, number>;
  unread?: string;
}

/** See the module's comment. */
export class SessionAlong {
  private readonly taken = new Map<string, Taken>();
  /** The target's objects, asked once: again when it did not say. */
  private worked: Promise<WorkedObjects> | undefined;

  constructor(private readonly target: OrgReader) {}

  /** What is read before a delete, of nothing yet. */
  before(): GoneAlong {
    const { target } = this;
    return new GoneAlong({
      describe: async (name) => targetWriteFieldsOf({ name, ...(await target.describe(name)) }),
      query: (soql) => target.query(soql),
      ...(target.workedObjects ? { objects: () => this.objects() } : {}),
    });
  }

  /**
   * Add what went with the records of a delete.
   *
   * @param along - What was read before it.
   * @param wanted - The records sent, of each object.
   * @param gone - Whether the target deleted one.
   */
  add(
    along: GoneAlong,
    wanted: ReadonlyMap<string, readonly string[]>,
    gone: (id: string) => boolean,
  ): void {
    for (const [name, ids] of wanted) {
      const deleted = new Set(ids.filter(gone)).size;
      if (deleted === 0) continue;
      const taken = this.taken.get(name) ?? { deleted: 0, along: new Map<string, number>() };
      this.taken.set(name, taken);
      taken.deleted += deleted;
      const { goneAlong = [], goneAlongUnread } = along.of(name, gone);
      for (const { objectApiName, records } of goneAlong) {
        taken.along.set(objectApiName, (taken.along.get(objectApiName) ?? 0) + records);
      }
      if (goneAlongUnread !== undefined) taken.unread ??= goneAlongUnread;
    }
  }

  /** What went along with everything the session deleted so far, and why more may have. */
  notes(say: Say): string[] {
    const { alongCount, wentAlong, wentAlongOne, wentAlongUnread } = SESSION_TEXTS;
    return [...this.taken].flatMap(([object, { deleted, along, unread }]) => {
      const counts = [...along].map(([name, count]) => say(alongCount, { object: name, count }));
      const text = deleted === 1 ? wentAlongOne : wentAlong;
      return [
        ...(counts.length > 0
          ? [say(text, { object, count: deleted, along: counts.join(', ') })]
          : []),
        ...(unread !== undefined ? [say(wentAlongUnread, { object, reason: unread })] : []),
      ];
    });
  }

  /** What the target would delete along with each of `ids`, records held for a decision. */
  async withEach(objectApiName: string, ids: readonly string[]): Promise<Map<string, HeldAlong>> {
    const along = this.before();
    await along.under(objectApiName, ids);
    return new Map(
      ids.map((id) => {
        const { goneAlong, goneAlongUnread } = along.of(objectApiName, (one) => one === id);
        return [
          id,
          {
            ...(goneAlong ? { goesAlong: goneAlong } : {}),
            ...(goneAlongUnread !== undefined ? { goesAlongUnread: goneAlongUnread } : {}),
          },
        ];
      }),
    );
  }

  private objects(): Promise<WorkedObjects> {
    const read = (this.worked ??= Promise.resolve(this.target.workedObjects?.() ?? new Set()));
    read.catch(() => {
      if (this.worked === read) this.worked = undefined;
    });
    return read;
  }
}
