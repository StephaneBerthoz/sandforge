/**
 * The records that came while a masking was under way, too late for it to
 * mask them: which of them are left with values, and who created them.
 *
 * They were told by their Id alone. One created with its masked fields empty,
 * as a flow makes a record of a name and nothing else, holds nothing to mask:
 * counted with the others, it ended the run partial and called for another,
 * which found nothing to write. They are read with the fields the run masks,
 * and one that holds nothing in them, or only what a masking writes
 * (`holdsNothingToMask`), is not among those left.
 *
 * Only a record read whole is left out: where a field the rules name is not
 * one the user reads, it may hold a value, and every record is counted.
 *
 * Most of what a read of the recent records gives was masked by the run: a
 * page is read by Id first, and what its records hold only when one of them
 * came too late.
 */

import type { DataOpsAnonymizationRule } from '@sandforge/shared';

import { CreatedByRunUser, type RunUserOrg } from './createdByRunUser.js';
import { holdsNothingToMask } from './leftBefore.js';
import type { IdPage } from './maskingPages.js';
import type { MaskingTally } from './maskingTally.js';

type Row = Record<string, unknown>;

/** What a run masks of an object. */
export interface MaskedOfObject {
  /** The fields it reads, their names comma separated, the Id among them. */
  select: string;
  /** The fields its rules name that the user does not read. */
  missing: readonly string[];
  /** The rules a record takes, by its kind of account. */
  rulesOf: (row: Row) => readonly DataOpsAnonymizationRule[];
}

/** What is asked of the org, and of the rules of the run. */
export interface LateRecordsOrg extends RunUserOrg {
  masked(objectApiName: string): Promise<MaskedOfObject>;
}

/** See the module's comment. */
export class LateRecords {
  /** Which of the records left the user the run writes as created. */
  private readonly byRunUser: CreatedByRunUser;

  constructor(private readonly org: LateRecordsOrg) {
    this.byRunUser = new CreatedByRunUser(org);
  }

  /** The fields a read of the records that came is made with: those the run masks, and their creator. */
  async select(objectApiName: string): Promise<string> {
    const told = (await this.byRunUser.select(objectApiName)).split(', ');
    const { select } = await this.org.masked(objectApiName);
    return [...new Set([...told, ...select.split(', ')])].join(', ');
  }

  /**
   * Of a page of recent records, those that came too late and hold a value to
   * mask, read with {@link select}.
   *
   * @param read - The page, with the fields it is given.
   * @param late - Which of its records came too late, given the page; asked for once it holds one.
   */
  async among(
    objectApiName: string,
    read: (fields: string) => Promise<IdPage>,
    late: (ids: readonly Row[]) => Promise<(row: Row) => boolean>,
  ): Promise<IdPage> {
    const ids = await read('Id');
    if (ids.rows.length === 0) return ids;
    const isLate = await late(ids.rows);
    if (!ids.rows.some(isLate)) return { ...ids, rows: [] };
    const page = await this.whole(objectApiName, read);
    return { ...page, rows: page.rows.filter(isLate) };
  }

  /** Of a page of records all of which came too late, those that hold a value to mask. */
  async whole(objectApiName: string, read: (fields: string) => Promise<IdPage>): Promise<IdPage> {
    const page = await read(await this.select(objectApiName));
    const toMask = await this.toMask(objectApiName);
    return { ...page, rows: page.rows.filter(toMask) };
  }

  /** Whether a record of an object, read with {@link select}, holds a value the run would mask. */
  async toMask(objectApiName: string): Promise<(row: Row) => boolean> {
    const { missing, rulesOf } = await this.org.masked(objectApiName);
    return (row) => missing.length > 0 || !holdsNothingToMask(row, rulesOf(row));
  }

  /** Count in `tally` those of these records the user of the run created; their Ids. */
  countOwn(tally: MaskingTally, rows: readonly Row[]): Promise<string[]> {
    return this.byRunUser.count(tally, rows);
  }
}
