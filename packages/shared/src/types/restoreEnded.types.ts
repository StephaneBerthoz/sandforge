import type { ValueRefused } from './sync.types.js';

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

/** What a restore, or an erasure, says beside its own words, by the code of the notification that says it alone. */
export interface RestoreNotice {
  code: string;
  params: Record<string, string | number>;
}

/**
 * What a run notes beside its counts: its code, for the page to word it by, and
 * its sentence, for the log and the command line.
 */
export interface RunNotice {
  code: string;
  params?: Record<string, string | number>;
  message: string;
}

/**
 * What a restore, or an erasure, that broke part way says, for its page to
 * word it: the `message` of its error says both, in English.
 */
export interface RestoreBroken {
  /** What broke it, as it was said. */
  said: string;
  /** What it told, or what the duplicate rules wrote, before it broke. */
  notices: RestoreNotice[];
}

/**
 * What a restore that ended short of its backup, or told something of what it
 * brought back, did: for its notification to say in the interface language.
 * What it brought back from the recycle bin is said by a notification of its own.
 */
export interface RestoreEndedShort {
  /** The org it wrote to, as the user calls it. */
  org: string;
  /** A Stop ended it before every batch was written. */
  cancelled?: true;
  /** Rows written back that the org held once read again. */
  written: number;
  /** Rows the org already held as the backup does. */
  unchanged: number;
  /** Rows the org refused. */
  failed: number;
  /** Rows left as someone changed them while their update waited to go again: the org refused none. */
  changedMeanwhile?: number;
  /** The first refusal, in the org's words. */
  refusal?: { objectApiName: string; said: string };
  /** The objects it had only part of in the backup; absent when it had them whole. */
  shortfall?: RestoreShortObject[];
  /**
   * How many records the org no longer takes a value of, those keeping what
   * the field holds now, and of each field how many and why; absent when it
   * took them all.
   */
  valuesRefused?: { total: number; fields: Array<Omit<ValueRefused, 'ids'>> };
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
   * Of a Sync run's backup, the records of each object it kept as changed
   * since, a job of the run that may have written them not read back; absent
   * when there is none.
   */
  keptLate?: Array<{ objectApiName: string; count: number }>;
  /**
   * What the maskings left stopped were told of the records put back, or could
   * not be, and what the duplicate rules wrote.
   */
  notices?: RestoreNotice[];
}
