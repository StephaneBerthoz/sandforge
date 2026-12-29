/**
 * What an act about to put records back would do to the DataOps maskings
 * left stopped on the org: the removal of a Sync run, the undo of an
 * emptying. Read before the act, for its preview and its confirmation.
 */

/** What an act would do to the maskings left stopped; absent where it would do nothing to them. */
export interface MaskingsAhead {
  /**
   * Per object, the records that come back in clear though a stopped masking
   * had gone past them: at most, as the org may refuse some or hold them no
   * more.
   */
  inClear: Array<{
    objectApiName: string;
    records: number;
    /** Of those, the ones that come back from the recycle bin with the record they hang from. */
    along?: number;
  }>;
  /** Set when where a masking of whole objects stopped is forgotten: it is to be run again. */
  forgotten?: true;
  /** The maskings in slices still open whose resume takes some of the records again. */
  slices?: Array<{
    setId: string;
    /** Those it masks again. */
    maskAgain?: number;
    /** Held to a filter, those it reads again, and masks if the filter still chooses them. */
    readAgain?: number;
  }>;
  /** The records that come back which a masking held to a filter never read, and whose resume leaves them. */
  neverRead?: Array<{ setId: string; objectApiName: string; records: number }>;
  /** The objects whose recycle bin could not be read: some of their records may come back uncounted. */
  unread?: Array<{ objectApiName: string; reason: string }>;
  /** Why the act would stop before it puts these records back: a masking could not be told of them. */
  stops?: string;
  /** Why the rest could not be read, when it could not. */
  failed?: string;
}
