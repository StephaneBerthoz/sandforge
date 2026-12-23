/**
 * Which rows a masking read, or a restore put back, in a few characters: how
 * many, and a sum of a hash of each Id, whatever the order they came in. Two
 * of them are equal when the rows were the same, and what is kept of a run
 * names no record.
 */

import { createHash } from 'node:crypto';

/** What {@link RowsDigest.toString} writes. */
export const ROWS_DIGEST = /^\d{1,12}-[0-9a-f]{1,32}$/;

const MODULUS = 1n << 128n;

/** The digest of rows added one after the other. */
export class RowsDigest {
  private count = 0;
  private sum = 0n;

  /** Add the row of `id`, 15 or 18 characters. */
  add(id: string): void {
    const hash = createHash('sha256').update(id.slice(0, 15)).digest('hex').slice(0, 32);
    this.count++;
    this.sum = (this.sum + BigInt(`0x${hash}`)) % MODULUS;
  }

  toString(): string {
    return `${this.count}-${this.sum.toString(16)}`;
  }
}
