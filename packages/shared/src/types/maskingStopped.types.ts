import type { WhyCallFailed } from './callFailure.types.js';
import type { MaskedInPart } from './dataops.types.js';
import type { MaskingResumeObject } from './messages/dataops.messages.js';

/** What a masking did before it ended with records left, whatever ended it. */
export interface MaskingCounts {
  /** The org it was masking, as the user calls it. */
  org: string;
  /** Records written masked. */
  masked: number;
  /** Records read that held nothing to mask, and were not written. */
  nothingToMask: number;
  /** Per object, the records that still hold their original values, or some of them ({@link inPart}). */
  left: Array<{ objectApiName: string; records: number }>;
  /** Of those, the records masked but for the fields the org takes no other value in. Absent when none. */
  butForAField?: number;
  /** Those, by object, with the fields that keep what they held. Absent when none. */
  inPart?: MaskedInPart[];
  /** Of those, the records a text of which was redacted, before the org refused the rest or gave no answer. */
  textsAlone?: number;
  /**
   * Of those, the records that may be masked all the same: the answer to their
   * update was lost. Absent when none.
   */
  mayBeMasked?: number;
  /**
   * Of those, the records left as someone changed them while their update
   * waited to go again: the org refused none of them. Absent when none.
   */
  changedMeanwhile?: number;
  /** The org did not say what its duplicate rules wrote meanwhile, which stays. */
  duplicatesUnread?: true;
}

/**
 * A masking an error stopped with records still to mask: why, what it did,
 * and what carries it on, for the page to say in its own language.
 */
export interface MaskingStopped extends MaskingCounts, WhyCallFailed {
  /**
   * The run Resume carries on, and when it stopped; `slices` when it masks in
   * slices, `rebuilt` when where it stopped was made again from the rest of
   * what this computer holds; `objects`, those with records the org would
   * refuse again, or masked but for a field, which it does not mask again, or
   * masked with their history and posts still to delete, or with copies of
   * events it could not tell masked, which it does not read again. Absent when
   * this computer cannot carry it on.
   */
  resume?: {
    id: string;
    savedAt: string;
    slices?: true;
    rebuilt?: true;
    objects?: Array<
      Pick<
        MaskingResumeObject,
        'objectApiName' | 'refusedToStay' | 'keepAValue' | 'copiesLeft' | 'historyOf'
      >
    >;
  };
}

/** A masking that ended by itself and left something, for its notification to say. */
export interface MaskingEndedShort extends MaskingCounts {
  /** A Stop, the org's daily API requests, or the end of its records. */
  why: 'cancelled' | 'apiLimit' | 'ended';
  /** The first refusal, in the org's words. */
  refusal?: { objectApiName: string; said: string };
  /** The duplicate record sets the org's rules wrote meanwhile, which stay. */
  duplicateSets?: number;
  /** With no set of theirs, the items they added to others. */
  duplicateItems?: number;
}
