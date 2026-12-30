/**
 * The orders a run activates short of products it never read.
 *
 * A plan can read an object for a part: the first records of a table past what
 * a run copies of one, the records kept to fit the target's storage, those
 * another object names. The platform activates an order that has one product,
 * and the count of those it lacks took the products the run had read alone: an
 * order whose second product was cut read as whole.
 */
import { STATUS_NEEDS_CHILDREN } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { logger } from '../../logger.js';
import type { ShortOfRows } from '../forge/stages/ShortOfRows.js';
import { IDS_PER_READ } from './SchemaScanner.js';

/** A record of the run about to be given back its status. */
export interface OwedAStatus {
  readonly objectApiName: string;
  /** Its id in the target. */
  readonly id: string;
  /** Its id in the source. */
  readonly sourceId: string;
}

/** Counts, per record whose status needs rows under it, those the run read and those the source holds. */
export class RowsNeverRead {
  /** How many rows the run read under a record, by the record's id in the source. */
  private readonly readUnder = new Map<string, number>();

  constructor(private readonly short: Pick<ShortOfRows, 'neverRead' | 'notCounted'>) {}

  /** Note the rows of `objectApiName` a read returned. */
  read(objectApiName: string, rows: readonly Readonly<Record<string, unknown>>[]): void {
    const child = Object.values(STATUS_NEEDS_CHILDREN).find((c) => c.object === objectApiName);
    if (!child) return;
    for (const row of rows) {
      const parent = row[child.lookup];
      if (typeof parent !== 'string') continue;
      this.readUnder.set(parent, (this.readUnder.get(parent) ?? 0) + 1);
    }
  }

  /**
   * Tell the count of the rows each of `owed` lacks of those no read took: of
   * an object whose rows were read for a part, one request for each
   * {@link IDS_PER_READ} records. Those the source would not count are told as
   * such.
   *
   * @param inPart - Whether the run read an object for a part only.
   */
  async count(
    owed: readonly OwedAStatus[],
    inPart: (objectApiName: string) => boolean,
    querySource: SoqlQuery | undefined,
  ): Promise<void> {
    for (const [objectApiName, { object, lookup }] of Object.entries(STATUS_NEEDS_CHILDREN)) {
      if (!inPart(object)) continue;
      const records = owed.filter((record) => record.objectApiName === objectApiName);
      for (let at = 0; at < records.length; at += IDS_PER_READ) {
        const part = records.slice(at, at + IDS_PER_READ);
        try {
          if (!querySource) throw new Error('the run asks its source nothing');
          const ids = part.map(({ sourceId }) => `'${sanitizeSoqlValue(sourceId)}'`).join(', ');
          const by = assertSoqlIdentifier(lookup);
          const rows = await querySource(
            `SELECT ${by}, COUNT(Id) held FROM ${assertSoqlIdentifier(object)} ` +
              `WHERE ${by} IN (${ids}) GROUP BY ${by}`,
          );
          const held = new Map(rows.map((row) => [String(row[by]), Number(row['held'])]));
          for (const { id, sourceId } of part) {
            const unread = (held.get(sourceId) ?? 0) - (this.readUnder.get(sourceId) ?? 0);
            if (unread > 0) this.short.neverRead(id, unread);
          }
        } catch (err) {
          logger.warn(
            `[autopilot] the ${object} records of ${part.length} ${objectApiName} record(s) could not be counted in the source: ${extractErrorMessage(err)}`,
          );
          for (const { id } of part) this.short.notCounted(id);
        }
      }
    }
  }
}
