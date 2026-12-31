/**
 * What a restore brings back from the recycle bin before it writes.
 *
 * A record deleted since its backup is refused by an update — "entity is
 * deleted" — until it is brought back, with its Id and whatever pointed at it.
 * One that went along with its parent does not come back on its own: the org
 * answers that it is not in the bin, until the parent comes back and takes it
 * along. A backup keeps its objects in the order they were asked, contacts
 * before accounts as often as not: gone over in that order, the contacts of a
 * deleted account were refused, then came back with the account, reported as
 * rejected and without the backup's values. So the objects a record points at
 * come back before it does. An email points at its task, and it is the task
 * that comes back with the email: there, the email comes back first.
 */

import { sanitizeSoqlObjectName, type AuditObjectCounts } from '@sandforge/shared';
import type { Connection } from 'jsforce';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { insertionGroups } from '../../core/common/insertionOrder.js';
import { EMAIL_MESSAGE, TASK } from '../../core/common/platformRecords.js';
import { neverByItsOwnUndelete } from '../../core/removal/recycleBin.js';
import { emptyCounts } from '../audit/auditTrail.js';
import type { BackupRecord } from './BackupRecordStore.js';
import { LeftOutInBin, type LeftOutOfSet, type RecordsOf } from './leftOutInBin.js';
import { idLists, RECORDS_PER_CALL } from './RecordRemoval.js';

/** Reads the fields of an object, as a describe answers them. */
type DescribeLookups = (
  objectApiName: string,
) => Promise<{ fields: ReadonlyArray<{ referenceTo?: string[] | null }> }>;

/**
 * Per object of a backup, in lower case, the others of the backup its records
 * point at: those they may come back with. An object the org does not describe
 * points at none; an email comes back before the task it points at, which
 * Salesforce deletes and brings back with it.
 */
export async function parentsAmong(
  objects: readonly string[],
  describe: DescribeLookups,
): Promise<Map<string, Set<string>>> {
  const names = new Map(objects.map((name) => [name.toLowerCase(), name]));
  const parents = new Map<string, Set<string>>();
  for (const [key, name] of names) {
    const described = names.size > 1 ? await describe(name).catch(() => undefined) : undefined;
    const pointed = (described?.fields ?? [])
      .flatMap((field) => field.referenceTo ?? [])
      .map((parent) => parent.toLowerCase());
    parents.set(key, new Set(pointed.filter((parent) => parent !== key && names.has(parent))));
  }
  const [email, task] = [EMAIL_MESSAGE.toLowerCase(), TASK.toLowerCase()];
  if (names.has(email)) {
    parents.get(email)?.delete(task);
    parents.get(task)?.add(email);
  }
  return parents;
}

/** What bringing records back from the recycle bin reads, and what it tells. */
export interface BinOfRestore<Part> {
  /** The backup's records of a part, a batch at a time; undefined when it holds none. */
  recordsOf(part: Part): Promise<AsyncIterable<readonly BackupRecord[]> | undefined>;
  stopped(): boolean;
  log(line: string): void;
  /**
   * Told of records of an object just before the call that brings them back,
   * each once: they come back with the values they were deleted with.
   */
  before(objectApiName: string, ids: readonly string[]): Promise<void>;
  /** Send the call that brings `ids` back, for whoever keeps a note of it while it is out. */
  through?<Answer>(
    objectApiName: string,
    ids: readonly string[],
    send: () => Promise<Answer>,
  ): Promise<Answer>;
  /** Told of the records of an object that came back, a call that fails after them included. */
  back(objectApiName: string, ids: readonly string[]): void;
  /** Told that others may have come back with them that could not be looked for. */
  unsure(): void;
}

/**
 * The parts of a backup whose deleted records are brought back, each once: a
 * part after every part of the objects it points at, however far up.
 *
 * Every record of a part is brought back before any is written, so a row
 * pointing at another of the same object finds it there. A record no longer in
 * the recycle bin cannot come back with its Id; the write that follows reports
 * it as refused, which is what it is. An object whose rows cannot be read with
 * the deleted ones, or a record the bin will not give back, is likewise left to
 * that write and its report — which says "entity is deleted" and no more: why
 * the bin never gives one back is said in the log.
 */
export class PartsBroughtBack<Part extends { objectApiName: string }> {
  private readonly done = new Set<Part>();
  /**
   * Per part looked at, its records the bin still holds: not brought back yet,
   * or refused, as one deleted along with another is until that one is back.
   */
  private readonly inBin = new Map<Part, readonly string[]>();
  /** What comes along of the slices the restore leaves out, and which of it was told of. */
  private readonly leftOut?: LeftOutInBin<Part>;
  private readonly told = new Set<string>();

  /**
   * @param parts - The objects of a backup, or the slices of a set.
   * @param parents - What {@link parentsAmong} read of its objects.
   * @param leftOut - Of a set, the slices the restore leaves out.
   */
  constructor(
    private readonly conn: Pick<Connection, 'query' | 'queryMore' | 'soap'>,
    private readonly parts: readonly Part[],
    private readonly parents: ReadonlyMap<string, ReadonlySet<string>>,
    private readonly bin: BinOfRestore<Part>,
    leftOut?: LeftOutOfSet<Part>,
  ) {
    if (leftOut) this.leftOut = new LeftOutInBin(conn, leftOut, bin);
  }

  /** Bring back what `part` holds, and first what the objects it points at hold. */
  async before(part: Part): Promise<void> {
    const above = this.above(part.objectApiName.toLowerCase());
    for (const object of above) {
      for (const parent of this.parts) {
        if (parent.objectApiName.toLowerCase() === object) await this.once(parent);
      }
    }
    await this.once(part);
  }

  private async once(part: Part): Promise<void> {
    if (this.done.has(part)) return;
    this.done.add(part);
    const objectApiName = sanitizeSoqlObjectName(part.objectApiName);
    const deleted = await this.deletedOf(part);
    if (!deleted) return;
    const told = new Set(this.inBin.get(part));
    this.inBin.set(part, deleted);
    if (deleted.length === 0) return;
    // What was deleted along with these comes back with them, unasked and
    // unanswered: looked for now, and again once they are back. Of a part
    // gone over before this one, as of two objects that point at each other,
    // it is what the bin refused then.
    const along = await this.partsBelow(objectApiName);
    const leftOut = await this.leftOutAlong([
      ...deleted,
      ...along.flatMap((child) => this.inBin.get(child) ?? []),
    ]);
    const back = new Set<string>();
    /** How many the org will never bring back by their own undelete, by why. */
    const never = new Map<string, number>();
    try {
      for (let at = 0; at < deleted.length && !this.bin.stopped(); at += RECORDS_PER_CALL) {
        const call = deleted.slice(at, at + RECORDS_PER_CALL);
        const untold = call.filter((id) => !told.has(id));
        if (untold.length > 0) await this.bin.before(objectApiName, untold);
        const send = () => this.conn.soap.undelete(call);
        const answers = await (this.bin.through?.(objectApiName, call, send) ?? send());
        // One answer a record, in the order they were asked for.
        for (const [i, id] of call.entries()) {
          if (answers[i]?.success) back.add(id);
          const why = neverByItsOwnUndelete(answers[i]?.errors?.[0]?.message ?? '');
          if (why !== undefined) never.set(why, (never.get(why) ?? 0) + 1);
        }
      }
    } finally {
      this.inBin.set(
        part,
        deleted.filter((id) => !back.has(id)),
      );
      if (back.size > 0) this.bin.back(objectApiName, [...back]);
      for (const [why, count] of never) {
        this.bin.log(
          `[WARN] Rollback on ${objectApiName}: ${count} record(s) stay deleted — ${why}`,
        );
      }
    }
    if (back.size === 0) return;
    for (const child of along) {
      const name = sanitizeSoqlObjectName(child.objectApiName);
      this.inBin.set(child, await this.cameAlong(name, this.inBin.get(child) ?? []));
    }
    for (const { objectApiName: name, ids } of leftOut) await this.cameAlong(name, ids);
  }

  /** The parts of the objects below `object` that have records in the bin, each told of. */
  private async partsBelow(object: string): Promise<Part[]> {
    const below: Part[] = [];
    for (const child of this.below(object.toLowerCase())) {
      if (!this.inBin.has(child)) {
        const read = await this.deletedOf(child);
        if (!read && !this.bin.stopped()) this.bin.unsure();
        const ids = read ?? [];
        this.inBin.set(child, ids);
        if (ids.length > 0) {
          await this.bin.before(sanitizeSoqlObjectName(child.objectApiName), ids);
        }
      }
      if ((this.inBin.get(child) ?? []).length > 0) below.push(child);
    }
    return below;
  }

  /** The records of the parts left out that may come back with `ids`, each told of. */
  private async leftOutAlong(ids: readonly string[]): Promise<RecordsOf[]> {
    if (!this.leftOut) return [];
    const along = await this.leftOut.along(ids);
    if (this.leftOut.unread) this.bin.unsure();
    for (const { objectApiName, ids: found } of along) {
      const untold = found.filter((id) => !this.told.has(id));
      for (const id of untold) this.told.add(id);
      if (untold.length > 0) await this.bin.before(objectApiName, untold);
    }
    return along;
  }

  /**
   * Tell the records of an object that came back with others, those the bin no
   * longer holds, and give those it still does.
   */
  private async cameAlong(objectApiName: string, ids: readonly string[]): Promise<string[]> {
    const left = await this.deletedAmong(objectApiName, ids);
    if (!left) {
      this.bin.unsure();
      return [...ids];
    }
    const still = new Set(left);
    const came = ids.filter((id) => !still.has(id));
    if (came.length > 0) this.bin.back(objectApiName, came);
    return left;
  }

  /** The records of a part the recycle bin holds; undefined when it was not read whole. */
  private async deletedOf(part: Part): Promise<string[] | undefined> {
    const objectApiName = sanitizeSoqlObjectName(part.objectApiName);
    const batches = await this.bin.recordsOf(part);
    if (!batches) return [];
    const deleted: string[] = [];
    for await (const batch of batches) {
      const ids = batch.map((row) => row.Id).filter((id): id is string => typeof id === 'string');
      const found = await this.deletedAmong(objectApiName, ids);
      if (!found) return undefined;
      deleted.push(...found);
    }
    return deleted;
  }

  /** Of the records `ids` of an object, those the recycle bin holds; undefined when it was not read. */
  private async deletedAmong(
    objectApiName: string,
    ids: readonly string[],
  ): Promise<string[] | undefined> {
    const deleted: string[] = [];
    for (let at = 0; at < ids.length; at += RECORDS_PER_CALL) {
      if (this.bin.stopped()) return undefined;
      const some = ids.slice(at, at + RECORDS_PER_CALL);
      const [list] = idLists(some, some.length);
      try {
        const { records } = await this.conn.query<{ Id: string }>(
          `SELECT Id FROM ${objectApiName} WHERE Id IN (${list}) AND IsDeleted = true`,
          { scanAll: true },
        );
        deleted.push(...records.map((row) => row.Id));
      } catch (err: unknown) {
        this.bin.log(
          `[WARN] Rollback on ${objectApiName}: could not look for deleted records — ${extractErrorMessage(err)}`,
        );
        return undefined;
      }
    }
    return deleted;
  }

  /** The parts whose records point at `object`, however far down. */
  private below(object: string): Part[] {
    return this.parts.filter((part) =>
      this.above(part.objectApiName.toLowerCase()).includes(object),
    );
  }

  /** The objects above `object`, parents first. */
  private above(object: string): string[] {
    const found = new Map<string, ReadonlySet<string>>();
    const visit = (name: string): void => {
      for (const parent of this.parents.get(name) ?? []) {
        if (parent === object || found.has(parent)) continue;
        found.set(parent, this.parents.get(parent) ?? new Set());
        visit(parent);
      }
    };
    visit(object);
    return insertionGroups(found).flat();
  }
}

/** How many of `rows` are of the records `ids`, by their first fifteen characters. */
function rowsAmong(ids: ReadonlySet<string>, rows: ReadonlyArray<{ Id?: unknown }>): number {
  return rows.filter((row) => ids.has(String(row.Id).slice(0, 15))).length;
}

/**
 * The records a restore brought back from the recycle bin, for its message,
 * its answer and its audit entry.
 *
 * One came back with the values it was deleted with, most often those of the
 * backup: the restore then has nothing to write on it. A restore of 800
 * contacts deleted since said "0 records restored", though all 800 were back.
 * One that comes back with another value is written over as well, and is in
 * both counts. What the org brings back with them that the backup does not
 * hold, the tasks of a contact for one, is not counted.
 */
export class BackFromTheBin {
  private readonly ids = new Map<string, Set<string>>();
  /** Of those brought back, the ones among the restored: saved, and still held when read again. */
  private writtenOver = 0;
  /** Of those brought back, the ones that came back as the backup holds them. */
  private asBackedUp = 0;
  /** Whether others may have come back with them that could not be looked for. */
  private unlooked = false;

  /** Note the records of an object that came back. */
  came(objectApiName: string, ids: readonly string[]): void {
    if (ids.length === 0) return;
    const of = this.ids.get(objectApiName) ?? new Set<string>();
    for (const id of ids) of.add(id.slice(0, 15));
    this.ids.set(objectApiName, of);
  }

  /** Note that others may have come back that could not be looked for: a stop, or a read refused. */
  unsure(): void {
    this.unlooked = true;
  }

  /** Whether the records brought back are the least there were. */
  get atLeast(): boolean {
    return this.unlooked && this.ids.size > 0;
  }

  /** Records brought back so far. */
  get total(): number {
    let total = 0;
    for (const ids of this.ids.values()) total += ids.size;
    return total;
  }

  /**
   * Of the rows of a batch, how many were brought back.
   *
   * @param toWrite - Those of the batch the restore writes; the others already
   *   held the backup's values.
   */
  among(
    objectApiName: string,
    batch: ReadonlyArray<{ Id?: unknown }>,
    toWrite: ReadonlyArray<{ Id?: unknown }>,
  ): number {
    const of = this.ids.get(objectApiName);
    if (!of) return 0;
    const all = rowsAmong(of, batch);
    this.asBackedUp += all - rowsAmong(of, toWrite);
    return all;
  }

  /**
   * Note the rows of an object the org saved, among which some brought back.
   *
   * @param notHeld - The Ids, as in `saved`, of those it held otherwise once
   *   read again: a restore does not count them among the restored.
   */
  wroteOver(
    objectApiName: string,
    saved: ReadonlyArray<{ Id?: unknown }>,
    notHeld: readonly string[] = [],
  ): void {
    const of = this.ids.get(objectApiName);
    if (!of) return;
    const otherwise = new Set<unknown>(notHeld);
    this.writtenOver += rowsAmong(
      of,
      saved.filter((row) => !otherwise.has(row.Id)),
    );
  }

  /**
   * The records a restore handled when `restored` of them were written back:
   * one that is both counts once. One brought back whose write the org refused
   * is back all the same, and counts.
   */
  handled(restored: number): number {
    return restored + this.total - this.writtenOver;
  }

  /**
   * What a restore did, for its message: the records it wrote back, and those
   * it brought back, with how many of these are among the first. Nothing is
   * said of a count of none when the other holds some.
   */
  words(restored: number, noun: 'records ' | ''): string {
    const { total, writtenOver } = this;
    const one = noun === '' ? '' : `${total === 1 ? 'record' : 'records'} `;
    const back =
      `${this.atLeast ? 'at least ' : ''}${total} ${one}brought back from the recycle bin` +
      (writtenOver > 0 ? `, ${writtenOver} of them written over` : '');
    return [
      ...(restored > 0 || total === 0 ? [`${restored} ${noun}restored`] : []),
      ...(total > 0 ? [back] : []),
    ].join(', ');
  }

  /** What the message adds to the count of the rows left unwritten: those of them brought back. */
  unwrittenWords(): string {
    return this.asBackedUp > 0 ? `, ${this.asBackedUp} of them brought back` : '';
  }

  /** What a notification of the records brought back is worded by, in the language of the page. */
  toNotify(): { code: string; params: { records: number } } {
    return {
      code: this.atLeast ? 'RECORDS_BROUGHT_BACK_AT_LEAST' : 'RECORDS_BROUGHT_BACK',
      params: { records: this.total },
    };
  }

  /**
   * `counts`, what the restore did per object, with the records brought back
   * of each: of an object it had not reached when it stopped too.
   */
  counted(counts: readonly AuditObjectCounts[]): AuditObjectCounts[] {
    const missing = [...this.ids.keys()].filter(
      (name) => !counts.some((count) => count.objectApiName === name),
    );
    return [...counts, ...missing.map((objectApiName) => emptyCounts(objectApiName))].map(
      (count) => {
        const back = this.ids.get(count.objectApiName)?.size ?? 0;
        return back > 0 ? { ...count, broughtBack: back } : count;
      },
    );
  }

  /** The counts the audit entry keeps, and whether they are the least there were. */
  forTheTrail(counts: readonly AuditObjectCounts[]): {
    objects: AuditObjectCounts[];
    details?: { broughtBackAtLeast: true };
  } {
    return {
      objects: this.counted(counts),
      ...(this.atLeast ? { details: { broughtBackAtLeast: true } } : {}),
    };
  }
}
