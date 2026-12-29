/**
 * Which of the records the source deleted a run carries to the target, of an
 * object it reads for its related records alone (`relatedRecords`).
 *
 * Its reads hold to the contacts of the accounts a filter chose; its
 * deletions asked the recycle bin for every contact, and deleted in the
 * target one no run of the configuration had read. A deleted record is
 * related as a live one is: it names a record the run reads, or one the run
 * reads names it. What it hung from may have been deleted with it, an
 * account's contacts with their account, so the records the source deleted
 * of the other objects are read too, once one is left to tell. One an earlier
 * run of the configuration copied is that run's, whatever it hangs from now.
 */

import { idKey } from './sourceLookups.js';
import { names, type RelatedRecords, type SearchedObject } from './relatedRecords.js';
import { sourceReadWhere, type SyncDeltaReads } from './SyncDelta.js';
import { SYNC_READ_CAP_MAX } from './syncReadCap.js';

type Row = Record<string, unknown>;

/** What the source deleted of an object: its rows, and whether a bound left some unread. */
interface DeletedOf {
  rows: readonly Row[];
  truncated: boolean;
}

const keyOf = (row: Row): string => idKey(String(row.Id));

export class RelatedDeletions {
  /** What was read of each object's deleted records, and since when: a later point asks nothing more. */
  private readonly read = new Map<string, { since: string; deleted: Promise<DeletedOf> }>();

  private readonly searched: readonly SearchedObject[];

  /**
   * @param related - The related records the run found, and through which objects.
   * @param deletedRows - The source's recycle bin (`SyncDeltaReads.deletedRows`).
   */
  constructor(
    private readonly related: Pick<RelatedRecords, 'searched' | 'raisable'>,
    private readonly deletedRows: SyncDeltaReads['deletedRows'],
  ) {
    this.searched = related.searched;
  }

  private find(objectApiName: string): SearchedObject | undefined {
    return this.searched.find(({ name }) => name === objectApiName);
  }

  /** The fields its deleted rows are read with, for {@link among} to tell what they hang from. */
  fieldsOf(objectApiName: string): string[] {
    return (this.find(objectApiName)?.lookups ?? []).map(({ field }) => field);
  }

  /**
   * Of `rows`, deleted records of `objectApiName`, those related to a record
   * the run reads, or `copied` by an earlier run of the configuration.
   *
   * @param since - The point the rows were read from, as SOQL writes a datetime.
   * @throws {Error} When a read stopped at its bound and leaves one untold.
   */
  async among(
    objectApiName: string,
    rows: readonly Row[],
    since: string,
    copied: (sourceId: string) => boolean,
  ): Promise<Row[]> {
    const own = this.find(objectApiName);
    const told = new Set(rows.filter((row) => copied(String(row.Id))).map(keyOf));
    if (own) {
      for (const row of rows) {
        if (own.named.has(keyOf(row)) || this.hangsFrom(own, row, (parent) => parent.above)) {
          told.add(keyOf(row));
        }
      }
      if (rows.some((row) => !told.has(keyOf(row)))) {
        const { related, short } = await this.withTheDeleted(own, rows, since);
        for (const key of related) told.add(key);
        const untold = rows.filter((row) => !told.has(keyOf(row))).length;
        if (untold > 0 && short.size > 0) throw new Error(this.untoldWords(own, untold, short));
      }
    }
    return rows.filter((row) => told.has(keyOf(row)));
  }

  /** Why the tie of `untold` deleted records cannot be told, and what lets a run tell it. */
  private untoldWords(own: SearchedObject, untold: number, short: ReadonlySet<string>): string {
    const names = [...short].join(', ');
    const raise =
      this.related.raisable && this.searched.some((object) => object.cut)
        ? ', or raise the bound of the run (sandforge.sync.maxRecordsPerObject, ' +
          `--max-records-per-object on the command line; ${SYNC_READ_CAP_MAX} at most)`
        : '';
    return (
      `whether ${untold} deleted ${own.name} record(s) are related to those the run reads ` +
      `cannot be told, the ${names} records not having been read whole. Narrow the filter of ` +
      `${names}${raise}.`
    );
  }

  /** Whether a lookup of a row names, of another object searched, one of the records `of` gives. */
  private hangsFrom(
    object: SearchedObject,
    row: Row,
    of: (parent: SearchedObject) => ReadonlySet<string> | undefined,
  ): boolean {
    return object.lookups.some((lookup) => {
      const id = row[lookup.field];
      if (typeof id !== 'string' || id === '') return false;
      return this.searched.some(
        (parent) =>
          parent !== object &&
          names(lookup, parent) &&
          (parent.above.has(idKey(id)) || of(parent)?.has(idKey(id)) === true),
      );
    });
  }

  /**
   * The related records of the source as they were before its deletions, by
   * key: down from those it deleted that a filter selects, then up from all
   * of them, as the live ones are looked for; and the objects a bound left
   * some records of unread.
   */
  private async withTheDeleted(
    own: SearchedObject,
    rows: readonly Row[],
    since: string,
  ): Promise<{ related: ReadonlySet<string>; short: ReadonlySet<string> }> {
    const deleted = new Map<SearchedObject, readonly Row[]>();
    const short = new Set(this.searched.flatMap((object) => (object.cut ? [object.name] : [])));
    for (const object of this.searched) {
      if (object === own) {
        deleted.set(object, rows);
        continue;
      }
      const { rows: gone, truncated } = await this.deletedOf(object, since);
      deleted.set(object, gone);
      if (truncated) short.add(object.name);
    }

    // Down: what hung from one that was read, until nothing more did.
    const under = new Map<SearchedObject, Set<string>>();
    for (const [object, gone] of deleted) {
      under.set(object, new Set(object.related ? [] : gone.map(keyOf)));
    }
    for (let grown = true; grown;) {
      grown = false;
      for (const [object, gone] of deleted) {
        const keys = under.get(object);
        if (!object.related || !keys) continue;
        for (const row of gone) {
          if (keys.has(keyOf(row))) continue;
          if (!this.hangsFrom(object, row, (parent) => under.get(parent))) continue;
          keys.add(keyOf(row));
          grown = true;
        }
      }
    }

    // Up: what a related one named, itself included, until nothing more was.
    const related = new Set([...under.values()].flatMap((keys) => [...keys]));
    const named = new Set(this.searched.flatMap((object) => [...object.named]));
    for (let fresh: ReadonlySet<string> = new Set(related); fresh.size > 0;) {
      const next = new Set<string>();
      for (const [object, gone] of deleted) {
        for (const row of gone) {
          if (!fresh.has(keyOf(row))) continue;
          for (const { field } of object.lookups) {
            const id = row[field];
            if (typeof id === 'string' && id !== '') named.add(idKey(id));
          }
        }
      }
      for (const [object, gone] of deleted) {
        if (!object.related) continue;
        for (const key of gone.map(keyOf)) {
          if (related.has(key) || !named.has(key)) continue;
          related.add(key);
          next.add(key);
        }
      }
      fresh = next;
    }
    return { related, short };
  }

  /** The records of an object the source deleted since `since`, within its own filter. */
  private deletedOf(object: SearchedObject, since: string): Promise<DeletedOf> {
    if (!object.keepsDeleted) return Promise.resolve({ rows: [], truncated: false });
    const held = this.read.get(object.name);
    if (held && held.since <= since) return held.deleted;
    const deleted = this.deletedRows(
      object.name,
      object.lookups.map(({ field }) => field),
      sourceReadWhere(object.where, since) ?? '',
    ).then(({ records, truncated }) => ({ rows: records, truncated }));
    this.read.set(object.name, { since, deleted });
    return deleted;
  }
}
