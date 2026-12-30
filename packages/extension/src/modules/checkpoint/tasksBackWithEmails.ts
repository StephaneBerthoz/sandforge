/**
 * The tasks an undo sends to be brought back that came back before their turn
 * with an email it brought back first.
 *
 * Salesforce brings the task an email names back with the email alone
 * (`emailTaskTogether.ts`). The journal of a rewind of 1.95.1 or before lists
 * such a task on its own beside its email, deleted already as its turn came:
 * its undo found it in the org again, and said it back already, as of one
 * someone had brought back since. A rewind of this version names it with its
 * email, and its undo never sends it.
 */

import type { SyncUndeleteObjectResult } from '@sandforge/shared';
import { EMAIL_MESSAGE, TASK, type SoqlQuery } from '../../core/common/platformRecords.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import type { UndeleteCall } from '../sync/SyncRunUndelete.js';
import { countedAsBroughtBack } from './broughtBackAlong.js';
import { tasksBackWith, tasksInBinWith } from './emailTaskTogether.js';
import type { SpooledUndoPlans } from './rewindJournal.js';
import { RecordKeySet } from './spooledRunRecords.js';
import { answeredBack } from './undeleteAnswers.js';

const keyOf = (id: string): string => id.slice(0, 15);

/** How many records of an object an undo counts, or finds back with another. */
interface ObjectCount {
  objectApiName: string;
  count: number;
}

export class TasksBackWithEmails {
  /** The tasks that came back with an email, told as the calls that bring emails back are answered. */
  private readonly back = new RecordKeySet();
  /** Of the tasks it sent, those it found back so, the last call's among them until it is counted. */
  private found = 0;
  private uncounted = 0;

  private constructor(
    private readonly live: SoqlQuery,
    private readonly withBin: SoqlQuery,
    /** By the key of a record it brings back, the emails that come back with it. */
    private readonly under: ReadonlyMap<string, readonly string[]>,
  ) {}

  /**
   * Those of an undo's plans: undefined when it sends no task, or brings no
   * email back, and has nothing to read.
   */
  static async of(
    org: Pick<RemovalOrg, 'query' | 'queryDeleted'>,
    plans: Pick<SpooledUndoPlans, 'bringBack' | 'comesWithParent'>,
  ): Promise<TasksBackWithEmails | undefined> {
    const holds = (objects: readonly ObjectCount[], name: string): boolean =>
      objects.some(({ objectApiName, count }) => objectApiName === name && count > 0);
    const { bringBack, comesWithParent } = plans;
    const alongside = holds(comesWithParent.objects, EMAIL_MESSAGE);
    if (!holds(bringBack.objects, TASK)) return undefined;
    if (!alongside && !holds(bringBack.objects, EMAIL_MESSAGE)) return undefined;
    const under = new Map<string, string[]>();
    for await (const page of alongside ? comesWithParent.pages(EMAIL_MESSAGE) : []) {
      for (const { id, parent } of page) {
        under.set(keyOf(parent), [...(under.get(keyOf(parent)) ?? []), id]);
      }
    }
    type Rows = ReadonlyArray<Record<string, unknown>>;
    return new TasksBackWithEmails(
      async (soql) => (await org.query(soql)).records as Rows,
      async (soql) => (await org.queryDeleted(soql)).records as Rows,
      under,
    );
  }

  /** `undelete`, told of each call which tasks come back with the emails it brings back. */
  over(objectApiName: string, undelete: UndeleteCall): UndeleteCall {
    return async (ids) => {
      /** By the key of an email about to come back, that of the record it comes back with. */
      const rootOf = new Map<string, string>();
      const emails: string[] = [];
      for (const id of ids) {
        const own = objectApiName === EMAIL_MESSAGE ? [id] : (this.under.get(keyOf(id)) ?? []);
        for (const email of own) {
          rootOf.set(keyOf(email), keyOf(id));
          emails.push(email);
        }
      }
      const { tasks, untold } = await tasksInBinWith(this.withBin, emails);
      const answer = await undelete(ids);
      const back = new Set(answeredBack(answer, ids).map(keyOf));
      const cameBack = (email: string): boolean => back.has(rootOf.get(keyOf(email)) ?? '');
      const named = [
        ...tasks.filter(({ email }) => cameBack(email)),
        ...(await tasksBackWith(this.live, untold.filter(cameBack))),
      ];
      for (const { id } of named) this.back.add(id);
      return answer;
    };
  }

  /** Be told a record sent was in the org already as its turn came. */
  foundBack(id: string): void {
    if (!this.back.has(id)) return;
    this.found++;
    this.uncounted++;
  }

  /** What the call that just went came to, those of its tasks counted as brought back. */
  counted(objects: readonly SyncUndeleteObjectResult[]): SyncUndeleteObjectResult[] {
    const came = this.uncounted;
    this.uncounted = 0;
    return objects.map((object) =>
      object.objectApiName === TASK ? countedAsBroughtBack(object, came) : object,
    );
  }

  /** `came`, what came back with a record it brought back, per object, those tasks among it. */
  among(came: readonly ObjectCount[]): ObjectCount[] {
    if (this.found === 0) return [...came];
    const others = came.filter(({ objectApiName }) => objectApiName !== TASK);
    const named = came.find(({ objectApiName }) => objectApiName === TASK)?.count ?? 0;
    return [...others, { objectApiName: TASK, count: named + this.found }];
  }
}
