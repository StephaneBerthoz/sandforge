/**
 * What comes back from the recycle bin with a record a rewind brings back: a
 * contact with its account, an email's task with the email. Salesforce brings
 * it back with that record only, so the rewind never sends it, and it is
 * brought back all the same: counted so, never refused.
 */

import type { SyncUndeleteObjectResult } from '@sandforge/shared';
import { EMAIL_MESSAGE, TASK, type SoqlQuery } from '../../core/common/platformRecords.js';
import { tasksBackWith, tasksInBinWith, type TaskWithItsEmail } from './emailTaskTogether.js';
import { allRowsOf, type PlatformRecordsOrg } from './rewindPlatformRecords.js';
import { RecordKeySet } from './spooledRunRecords.js';

/** A record of the bin named as coming back with another, with its object. */
export interface ChildRecord {
  objectApiName: string;
  id: string;
}

const keyOf = (id: string): string => id.slice(0, 15);

/** The org read, its recycle bin among it when asked. */
interface ReadsTheBinToo extends PlatformRecordsOrg {
  query(soql: string, options?: { scanAll?: boolean }): ReturnType<PlatformRecordsOrg['query']>;
}

/**
 * The objects of a plan in the order it brings them back, the emails before
 * the tasks: a task gone with its email comes back with it, and is refused
 * sent before it.
 */
export function emailsBeforeTheirTasks<T extends { objectApiName: string }>(
  objects: readonly T[],
): T[] {
  const emails = objects.findIndex(({ objectApiName }) => objectApiName === EMAIL_MESSAGE);
  const tasks = objects.findIndex(({ objectApiName }) => objectApiName === TASK);
  if (tasks < 0 || emails < tasks) return [...objects];
  const order = [...objects];
  const [moved] = order.splice(emails, 1);
  order.splice(tasks, 0, moved);
  return order;
}

/** What came back with the records one rewind brought back, told as it goes. */
export class BroughtBackAlong {
  /** The records of the checkpoint the plan expects back with another, and never sends. */
  private readonly expected = new RecordKeySet();
  /** Every record named as coming back with one the rewind sends. */
  private readonly named = new RecordKeySet();
  /** Of the batch about to go, the emails whose task the bin did not tell, by what each hangs from. */
  private untold = new Map<string, string>();

  private readonly live: SoqlQuery;
  private readonly withBin: SoqlQuery;

  constructor(org: ReadsTheBinToo) {
    this.live = allRowsOf(org);
    this.withBin = allRowsOf({
      query: (soql) => org.query(soql, { scanAll: true }),
      queryMore: (nextRecordsUrl) => org.queryMore(nextRecordsUrl),
    });
  }

  /** Be told a record of the checkpoint the plan expects back with another. */
  expects(id: string): void {
    this.expected.add(id);
  }

  /** Be told a batch is about to go: what it leaves untold is its own. */
  begins(): void {
    this.untold = new Map();
  }

  /** Be told what comes back with a record about to go. */
  names(ids: Iterable<string>): void {
    for (const id of ids) this.named.add(id);
  }

  /** Whether a record was named as coming back with one the rewind sent. */
  cameWith(id: string): boolean {
    return this.named.has(id);
  }

  /**
   * The tasks the bin holds of `emails`, about to come back.
   *
   * @param rootOf - By key, the record of the batch each email hangs from.
   */
  async tasksOf(
    emails: readonly string[],
    rootOf: ReadonlyMap<string, string>,
  ): Promise<TaskWithItsEmail[]> {
    const { tasks, untold } = await tasksInBinWith(this.withBin, emails);
    for (const email of untold) this.untold.set(email, rootOf.get(keyOf(email)) ?? keyOf(email));
    return tasks;
  }

  /**
   * The tasks that came back with the emails of the batch that just went whose
   * task the bin did not tell, each with the record of the batch it hangs
   * from, among the records `back` it brought back.
   */
  async tasksCameWith(
    back: readonly string[],
  ): Promise<Array<TaskWithItsEmail & { root: string }>> {
    const keys = new Set(back.map(keyOf));
    const asked = [...this.untold].filter(([, root]) => keys.has(root)).map(([email]) => email);
    const tasks = await tasksBackWith(this.live, asked);
    return tasks
      .filter(({ id }) => !this.named.has(id))
      .map((task) => ({ ...task, root: this.untold.get(task.email) ?? keyOf(task.email) }));
  }

  /**
   * Of what was named under each record of a batch, by key, the records of the
   * checkpoint that came back with those of `back`, per object: brought back,
   * though never sent.
   */
  countOf(
    under: ReadonlyMap<string, readonly ChildRecord[]>,
    back: readonly string[],
  ): Map<string, number> {
    const came = new Map<string, number>();
    for (const id of back) {
      for (const child of under.get(keyOf(id)) ?? []) {
        if (!this.expected.has(child.id)) continue;
        came.set(child.objectApiName, (came.get(child.objectApiName) ?? 0) + 1);
      }
    }
    return came;
  }
}

/**
 * `object`, where `came` of the records it found back in the org already had
 * come back with a record of the rewind: brought back by it, as those it sent.
 */
export function countedAsBroughtBack(
  object: SyncUndeleteObjectResult,
  came: number,
): SyncUndeleteObjectResult {
  const taken = Math.min(came, object.alreadyBack);
  if (taken === 0) return object;
  return {
    ...object,
    undeleted: object.undeleted + taken,
    alreadyBack: object.alreadyBack - taken,
  };
}
