/**
 * An object a restore had only part of: fewer records in the backup than it
 * lists, or than the org held as it was taken. The others stay as they are.
 */
export interface RestoreShortObject {
  objectApiName: string;
  /** The records the backup had of it to put back. */
  held: number;
  /**
   * Of how many: those the backup lists when they are not all found, those
   * the org held as it was taken otherwise; absent when nothing counted them.
   */
  of?: number;
  /**
   * Why: the backup's file is no longer all on this machine, or what stopped
   * the backup. Absent from a backup taken before that was recorded.
   */
  why?: 'not_found' | 'cap' | 'failure' | 'not_reached';
}

/**
 * What a restore of some slices of a masking left masked on person accounts:
 * the backup of an object masked second holds what the first masking wrote.
 */
export interface RestoreLeftMasked {
  /** The object masked second, and its slices the restore put back. */
  objectApiName: string;
  slices: number[];
  /** The object masked first, and its slices to put back after them. */
  after: { objectApiName: string; slices: number[] };
}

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
  /** The objects it had only part of in the backup; absent when it had them whole. */
  shortfall?: RestoreShortObject[];
  /** The masking the backup was taken for still counts, its page says why. */
  maskingCounts?: true;
  /** Its page lists what it left as it was, or could not read back, and why. */
  listed?: true;
  /** What it put back that stays masked until other slices follow; absent when nothing does. */
  leftMasked?: RestoreLeftMasked;
  /**
   * Of a Sync run's backup, the records of each object it took for what an
   * update of the run that got no answer wrote, not for changed since; absent
   * when there is none.
   */
  landedLate?: Array<{ objectApiName: string; count: number }>;
  /**
   * What the maskings left stopped were told of the records put back, and
   * what the duplicate rules wrote, as the notifications that say it alone
   * carry it.
   */
  notices?: Array<{ code: string; params: Record<string, string | number> }>;
}
