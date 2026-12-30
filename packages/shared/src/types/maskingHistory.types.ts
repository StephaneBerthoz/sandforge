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
 * The feed of a record keeps the same, as posts: Salesforce follows the name of
 * a contact in its feed as it delivers an org, and a masking read there "First
 * name: the real one → the made-up one". What the posts hold is said, counted
 * and deleted beside the lines of history, by the same choice (`feed`).
 *
 * Counts, object and field names only: never a value a line or a post holds.
 */

/** What field history keeps of the fields a run writes, on one object it writes. */
export interface MaskingHistoryObject {
  objectApiName: string;
  /**
   * Its history object, as its describe names it: `ContactHistory`,
   * `X__History`; of a feed, `ContactFeed`.
   */
  historyObject: string;
  /**
   * Set of the object's feed, in place of its field history: `rows` then
   * counts posts, each the changes of one save. The run asks Salesforce to
   * make none of what it writes, and says as it ends those it made all the
   * same (`MaskingHistoryRunObject.made`).
   */
  feed?: true;
  /**
   * Set of an object other than those an erasure is of, whose records point,
   * or pointed, at the person: `rows` then counts what names them there, and
   * `trackedFields` says the lookups that did.
   */
  elsewhere?: true;
  /**
   * The fields the run writes whose changes the history keeps now, values with
   * them, by API name; of a feed, those its posts already hold a value of.
   */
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
  /** Of the posts of a feed, those people commented on: kept unless asked. Absent when none is. */
  commented?: number;
  /**
   * Of an object whose records point, or pointed, at a person: of `rows`,
   * those that hold the name of the person and no Id, which may be about
   * someone else called so. Absent when none does.
   */
  byNameAlone?: number;
  /**
   * Of the posts of a feed, those that say a change of a field the run does
   * not write as well, which goes with them. Absent when none does.
   */
  withOtherFields?: number;
  /** Whether the user may delete those lines: the org's preference and the permission. */
  deletable: boolean;
  /** What the org would not say, in its words: the tracking or the count is then unknown. */
  unread?: string;
}

/**
 * Why a run made a post of a record it wrote over, which it asks Salesforce
 * not to: `refused`, the SOAP API, which alone takes an update that makes no
 * post, refused its calls; `character`, a value of the record holds a
 * character that API does not carry; `held`, a text of it is written only if
 * nobody changed the record since it was read, which REST alone checks;
 * `duplicate`, a duplicate rule refused it, and REST alone names the record
 * the rule matched.
 */
export type PostMadeFor = 'refused' | 'character' | 'held' | 'duplicate';

/** What a run did with the field history of one object it wrote, as its end says it. */
export interface MaskingHistoryRunObject {
  objectApiName: string;
  historyObject: string;
  /** Set of the object's feed: what is counted is posts. */
  feed?: true;
  /** Set of an object whose records point, or pointed, at a person erased. */
  elsewhere?: true;
  /** The fields it wrote whose changes the history keeps, by API name. */
  trackedFields: string[];
  /** Lines it deleted for good; absent when it was not asked to delete any. */
  deleted?: number;
  /** Lines the org would not delete. */
  refused?: number;
  /**
   * Lines still holding a value of a field it wrote, for the records it wrote
   * and read, counted after. Absent when it read none of them: what they hold
   * is then not known.
   */
  left?: number;
  /** Counted on the first records it wrote alone: there are at least `left`. */
  atLeast?: true;
  /**
   * Set of a feed whose posts a run asked to delete the field history left
   * because the user may not delete one: it held none of what the run writes
   * before it, so those left are the ones the run made.
   */
  notDeletable?: true;
  /**
   * Of the posts left, those people commented on, which an act asked to delete
   * the history keeps for that. Absent when none is, and of an act asked for
   * those too, or whose user may delete no post: it is not what keeps them.
   */
  commented?: number;
  /** Of the posts left, those the run itself made as it wrote. Absent when it made none. */
  made?: number;
  /** Why it made them, each reason once. */
  madeBecause?: PostMadeFor[];
  /** Comments of people deleted with the posts they were written under, when asked. */
  commentsDeleted?: number;
  /**
   * Records it wrote whose history it did not reach: a cancel, the org's day
   * or an error stopped it first. A resume deletes it.
   */
  notReached?: number;
  /**
   * Records it wrote whose history the org would not read: whether it still
   * holds a value is not known, and `left` counts none of theirs. A resume of
   * a run that deletes it reads it again. Absent when every one was read.
   */
  notRead?: number;
  /**
   * Set of a feed whose posts are only counted, when the run stopped before it
   * counted those of the `notRead` records: the org refused none of them.
   */
  stopped?: true;
  /** What the org would not say or delete, in its words. */
  unread?: string;
}

/** What a run says of field history at its end. */
export interface MaskingHistoryRun {
  /**
   * Whether it was asked to delete the field history of what it wrote, and the
   * posts of its feed. When not, `objects` says what the feed still holds.
   */
  purge: boolean;
  objects: MaskingHistoryRunObject[];
}
