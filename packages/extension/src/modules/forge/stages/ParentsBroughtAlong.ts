/**
 * The parents a run brought along for rows that cannot be written without
 * them — copied one by one ("Auto-fetch parents", `OrphanExpander`), or read
 * by id ahead of the rows (`readParentsOutsideTheGraph`) — and those of them
 * that ended alone: written, and the rows they were brought for refused.
 *
 * Whether the target takes a row is known once it is sent, after its parents.
 * Run for real, a contact brought along for the relation of an account stayed
 * in the target with a person's name in it, the account and the relation
 * refused, and nothing the run said named it. What can be told before the
 * parent is sent is not sent (`parentsForNobody`, `OrphanExpander`); what is
 * left is told here, by the row each parent was named by.
 */

import type { ForgeParentsLeftAlone } from '@sandforge/shared';

type Row = Readonly<Record<string, unknown>>;

/** The ids of an object a result names: past them, the count alone. */
export const LEFT_ALONE_NAMED = 20;

/** Lookups that tie a record to no other the run writes. */
const TIES_TO_NOTHING = new Set([
  'Id',
  'OwnerId',
  'RecordTypeId',
  'CreatedById',
  'LastModifiedById',
]);

/** The ids a row holds in its other fields: a text of an id's length that is none names no parent. */
function idsIn(row: Row): string[] {
  return Object.entries(row).flatMap(([field, value]) =>
    typeof value === 'string' &&
    (value.length === 18 || value.length === 15) &&
    !TIES_TO_NOTHING.has(field)
      ? [value]
      : [],
  );
}

/** What the run knows of its records as it ends. */
export interface RecordsOfARun {
  /** The target's id of a source record the run wrote or linked, none otherwise. */
  get(sourceId: string): string | undefined;
  /** Whether the run created it. */
  isCreated(sourceId: string): boolean;
}

export class ParentsBroughtAlong {
  /** Per object, the ids the run asked for because rows need them: set by the run, which fills it. */
  readById: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  /** By source id, the object of each parent copied one by one. */
  private readonly copied = new Map<string, string>();
  /** The parents a row that is in the target names. */
  private readonly named = new Set<string>();
  /** The parents a row that did not go in names. */
  private readonly wanted = new Set<string>();
  /** Of each parent in the target, the records it names itself. */
  private readonly names = new Map<string, readonly string[]>();

  /** Note a parent copied for a row that needs it, as read. */
  copiedOne(objectApiName: string, source: Row): void {
    const id = source['Id'];
    if (typeof id !== 'string') return;
    this.copied.set(id, objectApiName);
    this.saw(source, true);
  }

  /** Note a row of the run, and whether the target holds it: which of the parents it names. */
  saw(row: Row, inTarget: boolean): void {
    if (this.copied.size === 0 && this.readById.size === 0) return;
    const ids = idsIn(row);
    for (const id of ids) {
      if (this.objectOf(id) !== undefined) (inTarget ? this.named : this.wanted).add(id);
    }
    const own = row['Id'];
    if (inTarget && typeof own === 'string' && this.objectOf(own) !== undefined) {
      this.names.set(own, ids);
    }
  }

  /**
   * The parents the run created and left alone, by object: a row that needs
   * each did not go in, no row in the target names it, and it names no record
   * of the run itself. The most an object names is {@link LEFT_ALONE_NAMED}.
   *
   * @param simulated - Of a simulation, whose ids never leave it: the ids are
   *   those of the source.
   */
  alone(records: RecordsOfARun, simulated: boolean): ForgeParentsLeftAlone[] {
    const byObject = new Map<string, ForgeParentsLeftAlone & { ids: string[] }>();
    for (const id of this.wanted) {
      const objectApiName = this.objectOf(id);
      const target = records.get(id);
      if (objectApiName === undefined || target === undefined || !records.isCreated(id)) continue;
      if (this.named.has(id)) continue;
      if (this.names.get(id)?.some((named) => records.get(named) !== undefined)) continue;
      const entry = byObject.get(objectApiName) ?? { objectApiName, rows: 0, ids: [] };
      entry.rows++;
      if (entry.ids.length < LEFT_ALONE_NAMED) entry.ids.push(simulated ? id : target);
      byObject.set(objectApiName, entry);
    }
    return [...byObject.values()];
  }

  /** The object of a parent brought along; undefined for any other id. */
  private objectOf(id: string): string | undefined {
    const copied = this.copied.get(id);
    if (copied !== undefined) return copied;
    for (const [objectApiName, ids] of this.readById) if (ids.has(id)) return objectApiName;
    return undefined;
  }
}
