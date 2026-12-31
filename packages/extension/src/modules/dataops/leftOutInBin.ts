/**
 * What comes back from the recycle bin along with the records a restore of
 * some slices of a set brings back, among the slices it leaves out.
 *
 * A contact deleted with its account comes back with it, unasked. Restored
 * alone, the slice of the accounts brought back the contacts of another slice:
 * no count said so, and a masking that had stopped past them was not told,
 * whose resume left them in clear.
 *
 * The slices left out may hold a million rows, so none is asked for by Id:
 * the bin of each object is read once for the records deleted since the set was
 * begun, with what their lookups name, and held against the slices' files. A
 * record comes back with one it names: those that name none of the records
 * brought back, nor one that does, are left out, deleted apart. The task of an
 * email comes back with the email that names it, read in the emails' own bin.
 */

import { sanitizeSoqlObjectName } from '@sandforge/shared';
import type { Connection } from 'jsforce';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { EMAIL_TASK_FIELD } from '../../core/common/emailTasks.js';
import { EMAIL_MESSAGE, TASK } from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { cursorPages, type PagedQuerySource } from '../forge/queryAllPages.js';
import type { BinOfRestore } from './restoreBin.js';

/** The parts of a set a restore leaves out, and since when a record of theirs may have been deleted. */
export interface LeftOutOfSet<Part> {
  parts: readonly Part[];
  /** Every object of the set, those the restore puts back among them. */
  objects: readonly string[];
  /** An ISO date: before the first of them was read. */
  since: string;
  /** The fields of an object, as a describe answers them. */
  describe(objectApiName: string): Promise<{
    fields: ReadonlyArray<{ name: string; referenceTo?: string[] | null }>;
  }>;
}

/** Records of an object, by the Ids the org gives them. */
export interface RecordsOf {
  objectApiName: string;
  ids: string[];
}

/** An org's answer of an object it does not have, or that the user may not see. */
export const NO_SUCH_OBJECT: ReadonlySet<unknown> = new Set(['NOT_FOUND', 'INVALID_TYPE']);

const keyOf = (id: string): string => id.slice(0, 15);

/** Of the slices a restore leaves out, the records that may come back with those it brings back. */
export class LeftOutInBin<Part extends { objectApiName: string }> {
  /** Per object, each record of its parts the bin holds, and the records it names. */
  private readonly inBin = new Map<string, Map<string, string[]>>();

  /** Whether an object was not read whole: some of its records may come back unseen. */
  unread = false;

  /** @param bin - What the restore reads its parts by, and says a refused read with. */
  constructor(
    private readonly conn: Pick<Connection, 'query' | 'queryMore'>,
    private readonly leftOut: LeftOutOfSet<Part>,
    private readonly bin: Pick<BinOfRestore<Part>, 'recordsOf' | 'stopped' | 'log'>,
  ) {}

  /** Per object, the records that name one of `ids`, and those that name one of these in turn. */
  async along(ids: readonly string[]): Promise<RecordsOf[]> {
    const coming = new Set(ids.map(keyOf));
    const objects = [
      ...new Set(this.leftOut.parts.map((part) => sanitizeSoqlObjectName(part.objectApiName))),
    ];
    for (const object of objects) await this.read(object);
    const found = new Map(objects.map((object) => [object, [] as string[]]));
    for (let more = true; more;) {
      more = false;
      for (const [object, of] of found) {
        for (const [id, names] of this.inBin.get(object) ?? []) {
          if (coming.has(keyOf(id)) || !names.some((name) => coming.has(name))) continue;
          coming.add(keyOf(id));
          of.push(id);
          more = true;
        }
      }
    }
    return [...found].flatMap(([objectApiName, of]) =>
      of.length > 0 ? [{ objectApiName, ids: of }] : [],
    );
  }

  /** Read the bin of an object, once, and keep what the parts left out hold of it. */
  private async read(objectApiName: string): Promise<void> {
    if (this.inBin.has(objectApiName)) return;
    const held = new Map<string, string[]>();
    this.inBin.set(objectApiName, held);
    try {
      const binned = await this.binned(objectApiName);
      if (binned.size === 0) return;
      for (const part of this.leftOut.parts) {
        if (sanitizeSoqlObjectName(part.objectApiName) !== objectApiName) continue;
        for await (const batch of (await this.bin.recordsOf(part)) ?? []) {
          for (const row of batch) {
            const found = typeof row.Id === 'string' ? binned.get(keyOf(row.Id)) : undefined;
            if (found) held.set(found.id, found.names);
          }
          this.goOn();
        }
      }
    } catch (err: unknown) {
      this.unread = true;
      if (this.bin.stopped()) return;
      this.bin.log(
        `[WARN] Rollback: which ${objectApiName} records of the slices left out come back from ` +
          `the recycle bin with those restored could not be read — ${extractErrorMessage(err)}`,
      );
    }
  }

  /**
   * The records of an object deleted since the set was begun, by the first
   * fifteen characters of their Ids, with what their lookups to the objects of
   * the set name, and of a task the email that names it. None where they have
   * no such lookup.
   */
  private async binned(
    objectApiName: string,
  ): Promise<Map<string, { id: string; names: string[] }>> {
    this.goOn();
    const found = new Map<string, { id: string; names: string[] }>();
    // Which an email points at, and which comes back with the email.
    const lookups = (await this.lookupsOf(objectApiName)).filter(
      (field) => objectApiName !== EMAIL_MESSAGE || field !== EMAIL_TASK_FIELD,
    );
    for await (const row of this.deletedRows(objectApiName, lookups)) {
      const id = String(row.Id);
      const names = lookups
        .map((field) => row[field])
        .filter((value): value is string => typeof value === 'string');
      if (names.length > 0) found.set(keyOf(id), { id, names: names.map(keyOf) });
    }
    if (objectApiName !== TASK || !(await this.emailsNameTheirTask())) return found;
    for await (const { Id: email, [EMAIL_TASK_FIELD]: id } of this.deletedRows(EMAIL_MESSAGE, [
      EMAIL_TASK_FIELD,
    ])) {
      if (typeof id !== 'string') continue;
      const task = found.get(keyOf(id)) ?? { id, names: [] };
      task.names.push(keyOf(String(email)));
      found.set(keyOf(id), task);
    }
    return found;
  }

  /** Whether the set holds emails, and the org shows this user the task each names. */
  private async emailsNameTheirTask(): Promise<boolean> {
    if (!this.leftOut.objects.includes(EMAIL_MESSAGE)) return false;
    return (await this.lookupsOf(EMAIL_MESSAGE)).includes(EMAIL_TASK_FIELD);
  }

  /** The rows of an object deleted since the set was begun, with those of its lookups; none without one. */
  private async *deletedRows(
    objectApiName: string,
    lookups: readonly string[],
  ): AsyncGenerator<Record<string, unknown>> {
    if (lookups.length === 0) return;
    const source: PagedQuerySource<Record<string, unknown>> = {
      query: async (soql) =>
        await this.conn.query<Record<string, unknown>>(soql, { scanAll: true }),
      queryMore: async (url) => await this.conn.queryMore<Record<string, unknown>>(url),
    };
    const soql =
      `SELECT Id, ${lookups.join(', ')} FROM ${objectApiName} ` +
      `WHERE IsDeleted = true AND SystemModstamp >= ${this.leftOut.since}`;
    for await (const page of cursorPages(source, soql)) {
      yield* page;
      this.goOn();
    }
  }

  /** The lookups of an object to those of the set, by name; none for one the org does not have. */
  private async lookupsOf(objectApiName: string): Promise<string[]> {
    const ofSet = new Set(this.leftOut.objects.map((object) => object.toLowerCase()));
    try {
      const { fields } = await this.leftOut.describe(objectApiName);
      return fields
        .filter((field) => field.referenceTo?.some((to) => ofSet.has(to.toLowerCase())))
        .map((field) => assertSoqlIdentifier(field.name));
    } catch (err: unknown) {
      if (NO_SUCH_OBJECT.has((err as { errorCode?: unknown } | null)?.errorCode)) return [];
      throw err;
    }
  }

  /** @throws Once the restore is stopped: what was read is not all there is. */
  private goOn(): void {
    if (this.bin.stopped()) throw new Error('stopped');
  }
}
