/**
 * The bound `--max-requests` puts on a command that only reads: a masking
 * verified, a clone's values, the records of the inventory counted again.
 *
 * Each counted its own statements against it. The org loaded through `sf`, its
 * session checked, its record read, and, of a clone, the run's records read
 * back before its values, were sent beside and said nowhere: a verification
 * told 40 requests at most sent more, and said fewer. The bound now holds all
 * of them, and one that connecting alone takes is refused with the number
 * that reads something.
 */

import type { Connection } from 'jsforce';
import type { ForgeRunObjectRecords } from '@sandforge/shared';
import { SLICE_REFUSAL } from '@sandforge/shared';

import { RequestTally } from '../src/core/connection/requestTally.js';
import { RECORDS_PER_CALL } from '../src/modules/dataops/RecordRemoval.js';
import type { CloneVerifyOptions } from '../src/modules/forge/forgeMaskingVerify.js';
import type { RunRefusal } from './runRefused.js';

/**
 * What connecting to an org sends at most before a read can be held back, and
 * the first describe and read after it.
 */
export const LEAST_TO_READ = 8;

/** What a bound no read fits in is refused with. */
function tooLowToRead(most: number, needed: number, taken: string): string {
  return (
    `--max-requests ${most} leaves nothing to read: ${taken} counted in it. ` +
    `Give ${needed} or more, or leave it out.`
  );
}

/**
 * Why the line of a command told `most` requests is refused, when connecting
 * to its org may take them all; undefined when it goes.
 */
export function boundTooLowToRead(most: number | undefined): string | undefined {
  if (most === undefined || most >= LEAST_TO_READ) return undefined;
  return tooLowToRead(most, LEAST_TO_READ, 'connecting to the org is');
}

/** Readings of a run's records before two agree, as a rule ({@link RunVerifier}). */
const READINGS = 2;

/** What the verification of the records reads beside them: the run's end, its user, what else it made. */
const READS_APART = 6;

/** The describes of an object of a run, in both orgs, and the sample of its lookups read in each. */
const READS_OF_AN_OBJECT = 6;

/**
 * What `clone --verify --values` sends both orgs, from the commands of `sf`
 * that load them on: the run's records verified, then its values.
 */
export class CloneVerifyRequests {
  private readonly all = new RequestTally();
  private readonly conns: Partial<Record<'source' | 'target', Connection>> = {};

  /** @param most - `--max-requests`; undefined when the line gives none. */
  constructor(private readonly most: number | undefined) {
    this.all.holdTo(most);
  }

  /** Count what `conn`, of one of the two orgs, sends from its loading on. */
  counted(side: 'source' | 'target', conn: Connection): Connection {
    this.all.count(conn);
    this.conns[side] = conn;
    return conn;
  }

  /** The requests both orgs were sent so far. */
  sent(): number {
    return this.all.sent();
  }

  /**
   * Why the verification is refused: its bound would not reach the first
   * value, both orgs connected and the run's records verified before it.
   *
   * @param records - The run's records, once both orgs are connected; before, what connecting takes alone is said.
   */
  tooLow(records?: readonly ForgeRunObjectRecords[]): RunRefusal | undefined {
    if (this.most === undefined) return undefined;
    const needed = Math.max(
      2 * LEAST_TO_READ,
      records === undefined ? 0 : this.sent() + aboutVerifying(records),
    );
    if (this.most >= needed) return undefined;
    const taken =
      records === undefined
        ? 'connecting to both orgs is'
        : 'connecting to both orgs, and the verification of the records that comes before the values, are';
    return {
      code: SLICE_REFUSAL.requestsTooLow,
      message: tooLowToRead(this.most, needed, taken),
    };
  }

  /**
   * How the verification of the values is counted and bounded: with a bound,
   * on what the rest left of it; without one, on its own.
   */
  ofTheValues(): Pick<CloneVerifyOptions, 'tallies' | 'alreadySent'> {
    const tallies = { source: new RequestTally(), target: new RequestTally() };
    if (this.conns.source) tallies.source.count(this.conns.source);
    if (this.conns.target) tallies.target.count(this.conns.target);
    return { tallies, ...(this.most !== undefined ? { alreadySent: this.sent() } : {}) };
  }

  /** What both orgs were sent, where the values' own line does not say it: no bound was given. */
  inAll(): string | undefined {
    if (this.most !== undefined) return undefined;
    return (
      `  in all: ${this.sent()} request(s) to both orgs, their connection and the ` +
      "verification of the run's records among them"
    );
  }
}

/** What verifying the records of a run, then reading its first values, sends both orgs, about. */
function aboutVerifying(records: readonly ForgeRunObjectRecords[]): number {
  const objects = records.filter(({ ids }) => ids.length > 0);
  return (
    READS_APART +
    objects.reduce(
      (sum, { ids }) =>
        sum + READS_OF_AN_OBJECT + READINGS * Math.ceil(ids.length / RECORDS_PER_CALL),
      0,
    )
  );
}
