/**
 * The orders a run gives their status without all of their products.
 *
 * The platform asks for one product under an order it activates, however many
 * the source holds: with one refused, the order went past Draft short of it,
 * and the run named the refused product alone.
 */
import type { StatusesGivenShort } from '@sandforge/shared';
import { STATUS_NEEDS_CHILDREN } from '../../../core/common/platformRecords.js';
import type { ExecutionErrorSample, ExecutionObjectError } from '../ForgeExecutor.js';

/** How many records of an object its report names, at most. */
const NAMED = 3;

/** The records of an object a run gave their status short of rows. */
interface GivenShort {
  count: number;
  samples: ExecutionErrorSample[];
  named: StatusesGivenShort['named'];
  /** Those the source would not count the rows of. */
  notCounted: number;
}

/** A row, by its id in the source, and that of the record it goes under. */
type RowUnder = readonly [row: string, parent: string];

/** Where the rows that did not go in are kept until the statuses go back: a run's journal, `ForgeRunStore`. */
export interface RowsNotIn {
  rowNotIn(row: string, parent: string): void;
  rowsNotIn(): Iterable<RowUnder>;
}

/** The same in memory, for a run that keeps no journal. */
function inMemory(): RowsNotIn {
  const rows: RowUnder[] = [];
  return { rowNotIn: (row, parent) => void rows.push([row, parent]), rowsNotIn: () => rows };
}

/**
 * Counts, per record whose status needs rows under it, the rows read for the
 * clone that did not get to the target, and says which of those records the
 * run gave their status all the same.
 *
 * The rows of a page are looked at once the next one is read, or its place in
 * the read is kept: they have been written by then, or refused. Those refused
 * are kept in the journal: a run of whole tables taken up between its products
 * and its statuses reads after its last id, never the refused product again,
 * and activated the order without a word of it.
 */
export class ShortOfRows {
  /** The rows last read. */
  private last: RowUnder[] = [];
  /** Per record, by its id in the target, how many of its rows are not there: once the statuses start going back. */
  private byTarget?: Map<string, number>;
  private readonly given = new Map<string, GivenShort>();
  /** Per record, by its id in the target, how many of its rows no read took. */
  private readonly unread = new Map<string, number>();
  /** The records, by their id in the target, whose rows the source would not count. */
  private readonly uncounted = new Set<string>();

  /**
   * @param inTheTarget - The id in the target of a record of the source, once written or linked to.
   * @param kept - The run's journal, which holds those of the parts before it too.
   */
  constructor(
    private readonly inTheTarget: (sourceId: string) => string | undefined,
    private readonly kept: RowsNotIn = inMemory(),
  ) {}

  /** Note the rows of `objectApiName` about to be written, those read before them being settled. */
  read(objectApiName: string, rows: readonly Record<string, unknown>[]): void {
    const lookup = lookupOfAStatus(objectApiName);
    if (!lookup) return;
    this.settle();
    for (const row of rows) {
      const id = row['Id'];
      const parent = row[lookup];
      if (typeof id === 'string' && typeof parent === 'string') this.last.push([id, parent]);
    }
  }

  /** Count a row of `objectApiName` the run took out of what it writes before writing any. */
  heldBack(objectApiName: string, row: Record<string, unknown>): void {
    const lookup = lookupOfAStatus(objectApiName);
    if (!lookup) return;
    const id = row['Id'];
    const parent = row[lookup];
    if (typeof id === 'string' && typeof parent === 'string') this.kept.rowNotIn(id, parent);
  }

  /**
   * Count the rows of a record that no read took, of an object the run read
   * for a part: `id` names the record in the target.
   */
  neverRead(id: string, rows: number): void {
    this.unread.set(id, (this.unread.get(id) ?? 0) + rows);
  }

  /** Note a record, by its id in the target, whose rows the source would not count. */
  notCounted(id: string): void {
    this.uncounted.add(id);
  }

  /** Keep, of the rows last read, those that are not in the target. */
  settle(): void {
    for (const [row, parent] of this.last) {
      if (this.inTheTarget(row) === undefined) this.kept.rowNotIn(row, parent);
    }
    this.last = [];
  }

  /** Told of each status given back: `id` names the record in the target. */
  gaveStatus(objectApiName: string, id: string, status: string): void {
    const child = STATUS_NEEDS_CHILDREN[objectApiName];
    if (!child) return;
    const count = (this.shortByTarget().get(id) ?? 0) + (this.unread.get(id) ?? 0);
    const uncounted = this.uncounted.has(id);
    if (count === 0 && !uncounted) return;
    const of = this.given.get(objectApiName) ?? { count: 0, samples: [], named: [], notCounted: 0 };
    this.given.set(objectApiName, of);
    if (uncounted) of.notCounted++;
    if (count === 0) return;
    of.count++;
    if (of.samples.length === NAMED) return;
    of.named.push({ id, lacks: count });
    // The command line has no retry of a run whose records were refused.
    of.samples.push({
      recordSummary: `${objectApiName} ${id} Status=${status}`,
      messages: [
        `Given this status without ${count} of the ${child.object} records it has in the source, ` +
          'which did not go in: it is not whole. Settle why first. In VS Code, Retry failed then ' +
          `sets it back to a draft, writes ${count === 1 ? `the ${child.object}` : 'them'} and ` +
          'gives it this status again. From the command line, delete what the run created with --remove, ' +
          'then run it again. By hand, set it back to a draft first where the target takes no ' +
          `${child.object} on one past Draft.`,
      ],
    });
  }

  /**
   * A note per object, of the records given their status so. It counts none
   * as failed: they are in the target, and the rows they lack are counted
   * under their own object.
   */
  reports(): ExecutionObjectError[] {
    return [...this.given].map(([objectApiName, { count, samples }]) => ({
      objectApiName,
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
      samples:
        count <= NAMED
          ? samples
          : [
              ...samples.slice(0, NAMED - 1),
              {
                recordSummary: `${objectApiName} (${count - NAMED + 1} more)`,
                messages: [
                  `Given their status without all of their ` +
                    `${STATUS_NEEDS_CHILDREN[objectApiName]?.object ?? ''} records too: what ` +
                    'makes those named whole does the same for these.',
                ],
              },
            ],
    }));
  }

  /**
   * The same per object, as counts, for a run whose ways out are not those
   * the note names: Seed's copy from another org, and Autopilot.
   */
  counted(): Map<string, StatusesGivenShort> {
    return new Map(
      [...this.given].map(([objectApiName, { count, named, notCounted }]) => [
        objectApiName,
        {
          lacking: STATUS_NEEDS_CHILDREN[objectApiName]?.object ?? '',
          records: count,
          named,
          ...(notCounted > 0 ? { notCounted } : {}),
        },
      ]),
    );
  }

  private shortByTarget(): ReadonlyMap<string, number> {
    if (!this.byTarget) {
      this.settle();
      this.byTarget = new Map();
      // Kept twice when a part read it again, and kept though it went in since.
      const counted = new Set<string>();
      for (const [row, parent] of this.kept.rowsNotIn()) {
        if (counted.has(row) || this.inTheTarget(row) !== undefined) continue;
        counted.add(row);
        const target = this.inTheTarget(parent);
        if (target !== undefined) this.byTarget.set(target, (this.byTarget.get(target) ?? 0) + 1);
      }
    }
    return this.byTarget;
  }
}

/** The lookup by which rows of `objectApiName` go under a record whose status needs them. */
function lookupOfAStatus(objectApiName: string): string | undefined {
  return Object.values(STATUS_NEEDS_CHILDREN).find(({ object }) => object === objectApiName)
    ?.lookup;
}
