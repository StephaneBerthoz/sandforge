/**
 * The records of other objects tied to those a masking masks: the tasks and
 * the events of a contact, its cases, the emails exchanged with it. No rule of
 * the run names them, so they keep what they hold, an address or a name of the
 * people masked among it.
 *
 * Counts, object and field names, codes: never a value read from the org.
 */

import type { MaskingFoundAs, MaskingToReadAgain } from './maskingVerification.types.js';

/** An object whose records are tied to those a run masks, and which the run leaves as they are. */
export interface MaskingTiedObject {
  objectApiName: string;
  /** The records tied; null when they were not counted. */
  records: number | null;
  /** Counted by more than one tie, which may reach the same records: at least that many. */
  atLeast?: true;
  /** Why they were not counted, as a code: the org refused, or the bound of requests came first. */
  unread?: string;
  /** Set where Salesforce lets no one change such records, whatever their describe says: a sent email. */
  neverChanged?: true;
}

/** A text field of tied records that still holds what the masking took away. */
export interface MaskingTiedField {
  fieldApiName: string;
  /** What was found: an address, a number by its last digits, a full name. */
  as: MaskingFoundAs;
  /** Records it was found on. */
  records: number;
  /** Ids of those records, the first ones: for the page, never an attestation. */
  ids?: string[];
}

/** Of a verification, the tied records of one object, read for the values the masking took away. */
export interface MaskingTiedVerified {
  objectApiName: string;
  /** Records read. */
  read: number;
  /** Of those, the records that still hold an address, a number or a name the masking took away. */
  holding: number;
  /** The fields that hold one. */
  fields: MaskingTiedField[];
  /** Texts for someone to read again: words that may be a name, and nothing counted in `holding`. */
  toReadAgain?: MaskingToReadAgain[];
  /**
   * Why not every tied record was read, as a code: the org refused, or the
   * bound of requests came first. More may hold one.
   */
  unread?: string;
  /**
   * Set beside `unread` when the org did not answer the read, and may once
   * asked again: the verification is incomplete then.
   */
  mayPass?: true;
  /** Set where Salesforce lets no one change such records: no masking takes the values away. */
  neverChanged?: true;
}

/** The code of tied records not read, or not counted, as the bound of requests came first. */
export const TIED_PAST_BOUND = 'MAX_REQUESTS';
