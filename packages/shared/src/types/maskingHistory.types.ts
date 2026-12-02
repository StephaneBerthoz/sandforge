/**
 * What field history keeps of what a masking, or an erasure in place, writes
 * over: said before it writes, and, when asked, deleted after.
 *
 * Asked live of a scratch org, an update of a tracked field wrote its
 * original value into the object's history (`ContactHistory.OldValue`), one
 * line per record and field: a masking left in the org, in clear, every value
 * it had just written over. A line of history is deleted for good, through
 * the REST API, once the org's preference "Enable Delete from Field History"
 * is on and the user holds the permission "Delete From Field History"; the
 * describe of the history object then says it is `deletable`.
 *
 * Counts, object and field names only: never a value a line holds.
 */

/** What field history keeps of the fields a run writes, on one object it writes. */
export interface MaskingHistoryObject {
  objectApiName: string;
  /** Its history object, as its describe names it: `ContactHistory`, `X__History`. */
  historyObject: string;
  /** The fields the run writes whose changes the history keeps now, values with them, by API name. */
  trackedFields: string[];
  /**
   * The fields the run writes whose changes the history tracks without their
   * value — a long text, a rich text: the org writes their line with no old
   * value nor new (`StringPlusClob`, `HtmlStringPlusClob`). Their lines hold
   * nothing to mask, are not counted in `rows`, and are not deleted. Absent
   * when there are none.
   */
  withoutValue?: string[];
  /**
   * Lines of history that already hold a value of a field the run writes,
   * for the records it is for; absent when they were not counted.
   */
  rows?: number;
  /** Counted on the first records the run is for alone: there are at least `rows`. */
  atLeast?: true;
  /** Whether the user may delete those lines: the org's preference and the permission. */
  deletable: boolean;
  /** What the org would not say, in its words: the tracking or the count is then unknown. */
  unread?: string;
}

/** What a run did with the field history of one object it wrote, as its end says it. */
export interface MaskingHistoryRunObject {
  objectApiName: string;
  historyObject: string;
  /** The fields it wrote whose changes the history keeps, by API name. */
  trackedFields: string[];
  /** Lines it deleted for good; absent when it was not asked to delete any. */
  deleted?: number;
  /** Lines the org would not delete. */
  refused?: number;
  /** Lines still holding a value of a field it wrote, for the records it wrote, counted after. */
  left?: number;
  /**
   * Records it wrote whose history it did not reach: a cancel, the org's day
   * or an error stopped it first. A resume deletes it.
   */
  notReached?: number;
  /** What the org would not say or delete, in its words. */
  unread?: string;
}

/** What a run says of field history at its end. */
export interface MaskingHistoryRun {
  /** Whether it was asked to delete the field history of what it wrote. */
  purge: boolean;
  objects: MaskingHistoryRunObject[];
}
