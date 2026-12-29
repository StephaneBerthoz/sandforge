/**
 * What a restore that ended short of its backup, or told something of what it
 * brought back, did: for its notification to say in the interface language.
 */
export interface RestoreEndedShort {
  /** The org it wrote to, as the user calls it. */
  org: string;
  /** A Stop ended it before every batch was written. */
  cancelled?: true;
  /** Rows written back that the org held once read again. */
  written: number;
  /** Records it brought back from the recycle bin. */
  broughtBack: number;
  /** Rows the org already held as the backup does. */
  unchanged: number;
  /** Rows the org refused. */
  failed: number;
  /** The first refusal, in the org's words. */
  refusal?: { objectApiName: string; said: string };
  /** The masking the backup was taken for still counts, its page says why. */
  maskingCounts?: true;
  /**
   * What nothing else says of it, a sentence each, written for the log: a run
   * whose records hold their values again, slices another one is to follow,
   * what the duplicate rules wrote.
   */
  rest: string[];
}
