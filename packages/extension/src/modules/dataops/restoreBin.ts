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
 * come back before it does.
 */

import { sanitizeSoqlObjectName, type AuditObjectCounts } from '@sandforge/shared';
import type { Connection } from 'jsforce';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { insertionGroups } from '../../core/common/insertionOrder.js';
import { emptyCounts } from '../audit/auditTrail.js';
import type { BackupRecord } from './BackupRecordStore.js';
import { idLists, RECORDS_PER_CALL } from './RecordRemoval.js';

/** Reads the fields of an object, as a describe answers them. */
type DescribeLookups = (
  objectApiName: string,
) => Promise<{ fields: ReadonlyArray<{ referenceTo?: string[] | null }> }>;

/**
 * Per object of a backup, in lower case, the others of the backup its records
 * point at. An object the org does not describe points at none.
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
 * that write and its report.
 */
export class PartsBroughtBack<Part extends { objectApiName: string }> {
  private readonly done = new Set<Part>();
  /** Per part, its records that were in the bin as one they may have gone there with came back. */
  private readonly beside = new Map<Part, readonly string[]>();

  /**
   * @param parts - The objects of a backup, or the slices of a set.
   * @param parents - What {@link parentsAmong} read of its objects.
   */
  constructor(
    private readonly conn: Pick<Connection, 'query' | 'soap'>,
    private readonly parts: readonly Part[],
    private readonly parents: ReadonlyMap<string, ReadonlySet<string>>,
    private readonly bin: BinOfRestore<Part>,
  ) {}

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
    if (!deleted || deleted.length === 0) return;
    // What was deleted along with these comes back with them, unasked and
    // unanswered: looked for now, and again once they are back.
    const along: Part[] = [];
    for (const child of this.below(objectApiName.toLowerCase())) {
      if (this.done.has(child)) continue;
      if (!this.beside.has(child)) {
        const read = await this.deletedOf(child);
        if (!read && !this.bin.stopped()) this.bin.unsure();
        const ids = read ?? [];
        this.beside.set(child, ids);
        if (ids.length > 0) {
          await this.bin.before(sanitizeSoqlObjectName(child.objectApiName), ids);
        }
      }
      if ((this.beside.get(child) ?? []).length > 0) along.push(child);
    }
    const told = new Set(this.beside.get(part));
    const back: string[] = [];
    try {
      for (let at = 0; at < deleted.length && !this.bin.stopped(); at += RECORDS_PER_CALL) {
        const call = deleted.slice(at, at + RECORDS_PER_CALL);
        const untold = call.filter((id) => !told.has(id));
        if (untold.length > 0) await this.bin.before(objectApiName, untold);
        const answers = await this.conn.soap.undelete(call);
        // One answer a record, in the order they were asked for.
        for (const [i, id] of call.entries()) if (answers[i]?.success) back.push(id);
      }
    } finally {
      if (back.length > 0) this.bin.back(objectApiName, back);
    }
    if (back.length > 0) for (const child of along) await this.cameAlong(child);
  }

  /** Tell the records of a part that came back with others: those the bin no longer holds. */
  private async cameAlong(part: Part): Promise<void> {
    const objectApiName = sanitizeSoqlObjectName(part.objectApiName);
    const ids = this.beside.get(part) ?? [];
    const left = await this.deletedAmong(objectApiName, ids);
    if (!left) {
      this.bin.unsure();
      return;
    }
    const still = new Set(left);
    const came = ids.filter((id) => !still.has(id));
    this.beside.set(part, left);
    if (came.length > 0) this.bin.back(objectApiName, came);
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
  /** Of those brought back, the ones the restore sent to the org to write over. */
  private written = 0;
  /** Of those brought back, the ones that came back as the backup holds them. */
  private asBackedUp = 0;
  /** Whether others came back, or may have, that could not be counted: a stop, or a read that failed. */
  atLeast = false;

  /** Note the records of an object that came back. */
  came(objectApiName: string, ids: readonly string[]): void {
    if (ids.length === 0) return;
    const of = this.ids.get(objectApiName) ?? new Set<string>();
    for (const id of ids) of.add(id.slice(0, 15));
    this.ids.set(objectApiName, of);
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
    const count = (rows: ReadonlyArray<{ Id?: unknown }>): number =>
      rows.filter((row) => of.has(String(row.Id).slice(0, 15))).length;
    const all = count(batch);
    const written = count(toWrite);
    this.written += written;
    this.asBackedUp += all - written;
    return all;
  }

  /** The records a restore handled when it wrote `restored` of them back: one that is both counts once. */
  handled(restored: number): number {
    return restored + this.total - this.written;
  }

  /**
   * What a restore did, for its message: the records it wrote back, and those
   * it brought back. Nothing is said of a count of none when the other holds some.
   */
  words(restored: number, noun: 'records ' | ''): string {
    const { total } = this;
    const one = noun === '' ? '' : `${total === 1 ? 'record' : 'records'} `;
    return [
      ...(restored > 0 || total === 0 ? [`${restored} ${noun}restored`] : []),
      ...(total > 0
        ? [`${this.atLeast ? 'at least ' : ''}${total} ${one}brought back from the recycle bin`]
        : []),
    ].join(', ');
  }

  /** What the message adds to the count of the rows left unwritten: those of them brought back. */
  unwrittenWords(): string {
    return this.asBackedUp > 0 ? `, ${this.asBackedUp} of them brought back` : '';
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
}
