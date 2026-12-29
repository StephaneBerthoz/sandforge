/**
 * The orders a run gives their status without all of their products.
 *
 * The platform asks for one product under an order it activates, however many
 * the source holds: with one refused, the order went past Draft short of it,
 * and the run named the refused product alone.
 */
import { STATUS_NEEDS_CHILDREN } from '../../../core/common/platformRecords.js';
import type { ExecutionErrorSample, ExecutionObjectError } from '../ForgeExecutor.js';

/** How many records of an object its report names, at most. */
const NAMED = 3;

/** The records of an object a run gave their status short of rows. */
interface GivenShort {
  count: number;
  samples: ExecutionErrorSample[];
}

/**
 * Counts, per record whose status needs rows under it, the rows read for the
 * clone that did not get to the target, and says which of those records the
 * run gave their status all the same.
 *
 * The rows of a page are looked at once the next one is read: they have been
 * written by then, or refused.
 */
export class ShortOfRows {
  /** The rows last read: each one's id in the source, and that of the record it goes under. */
  private last: Array<readonly [row: string, parent: string]> = [];
  /** Per record, by its id in the source, how many of its rows are not in the target. */
  private readonly missing = new Map<string, number>();
  /** The same by its id in the target, once the statuses start going back. */
  private byTarget?: Map<string, number>;
  private readonly given = new Map<string, GivenShort>();

  /** @param inTheTarget - The id in the target of a record of the source, once written or linked to. */
  constructor(private readonly inTheTarget: (sourceId: string) => string | undefined) {}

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
    const parent = lookup === undefined ? undefined : row[lookup];
    if (typeof parent === 'string') this.miss(parent);
  }

  /** Told of each status given back: `id` names the record in the target. */
  gaveStatus(objectApiName: string, id: string, status: string): void {
    const count = this.shortByTarget().get(id);
    const child = STATUS_NEEDS_CHILDREN[objectApiName];
    if (count === undefined || !child) return;
    const of = this.given.get(objectApiName) ?? { count: 0, samples: [] };
    this.given.set(objectApiName, of);
    of.count++;
    if (of.samples.length === NAMED) return;
    // The command line has no retry of a run whose records were refused.
    of.samples.push({
      recordSummary: `${objectApiName} ${id} Status=${status}`,
      messages: [
        `Given this status without ${count} of the ${child.object} records it has in the source, ` +
          'which did not go in: it is not whole. Settle why first. In VS Code, Retry failed then ' +
          `sets it back to a draft, writes ${count === 1 ? `the ${child.object}` : 'them'} and ` +
          'gives it this status again. From the command line, take the run back with --remove, ' +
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

  /** Count the rows last read that are not in the target. */
  private settle(): void {
    for (const [row, parent] of this.last) {
      if (this.inTheTarget(row) === undefined) this.miss(parent);
    }
    this.last = [];
  }

  private miss(parent: string): void {
    this.missing.set(parent, (this.missing.get(parent) ?? 0) + 1);
  }

  private shortByTarget(): ReadonlyMap<string, number> {
    if (!this.byTarget) {
      this.settle();
      this.byTarget = new Map();
      for (const [parent, count] of this.missing) {
        const target = this.inTheTarget(parent);
        if (target !== undefined) this.byTarget.set(target, count);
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
