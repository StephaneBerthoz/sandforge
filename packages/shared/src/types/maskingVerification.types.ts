/**
 * What a verification of a masking finds: the records a masking wrote over,
 * read again from the org and set against the values kept before it — the
 * snapshot the run took (Keep the values first), or the slices of a run in
 * slices — and what an attestation of it says.
 *
 * Counts, object and field names only, beside the Ids of the records that
 * still hold a value: those go to the page, which opens them, and never into
 * an attestation. No value read from the org is in any of it.
 */

/** Where the kept values come from: the snapshot of one run, or a set of slices. */
export type MaskingVerifiedFrom = 'snapshot' | 'slices';

/**
 * What a verification concludes: `clean`, every record kept was read and none
 * holds a value it held before; `left`, some still hold one, in the masked
 * field, elsewhere in the record, or in the field history; `incomplete`, none
 * was found but some records were not read — gone since, past the bound,
 * refused —, the set holds records no slice kept, or the history was not read.
 */
export type MaskingVerdict = 'clean' | 'left' | 'incomplete';

/** How a value kept from a masked field was found elsewhere in its record. */
export type MaskingFoundAs = 'email' | 'phone' | 'name';

/** A rule of the masking, as the attestation names it: the field and the method. */
export interface MaskingVerifiedRule {
  objectApiName: string;
  fieldApiName: string;
  /** The method it masked with; absent when it is no longer known. */
  method?: string;
}

/** One masked field of an object, compared record by record. */
export interface MaskingVerifiedField {
  fieldApiName: string;
  /** The method the field was masked with, when known. */
  method?: string;
  /** Records read whose kept value was not empty: the ones compared. */
  compared: number;
  /** Of those, the records that still hold the value kept: a value left. */
  left: number;
  /**
   * Of those, the records that hold it as their rule writes it: a constant
   * that was the value already, a truncation of a value no longer than what
   * it keeps, text a redaction found nothing in. Not a value left.
   */
  asItsRuleWrites: number;
  /** Ids of the records with a value left, the first ones: for the page, never an attestation. */
  leftIds?: string[];
}

/** A text field of an object in which records still hold a value kept from a masked field. */
export interface MaskingFoundElsewhere {
  fieldApiName: string;
  /** What was found: an address, a number by its last digits, a full name. */
  as: MaskingFoundAs;
  /** Records it was found on. */
  records: number;
  /** Ids of those records, the first ones: for the page, never an attestation. */
  ids?: string[];
}

/** One object of a verification. */
export interface MaskingVerifiedObject {
  objectApiName: string;
  /** Records the kept values hold of it. */
  kept: number;
  /** Records read again from the org and compared. */
  verified: number;
  /** Records the org did not give back by Id: deleted since, or out of the user's sight. */
  gone: number;
  /** Records not read: past the bound of requests, or refused by the org. */
  notRead: number;
  /** Why records of it were not read, as a code, when the org refused the read. */
  notReadCode?: string;
  /** The masked fields, compared. */
  fields: MaskingVerifiedField[];
  /** Where values kept from the masked fields were found in other text fields. */
  elsewhere: MaskingFoundElsewhere[];
  /** Text fields of the object read for values found elsewhere. */
  textFields: number;
  /** Masked fields the org no longer shows the user: not compared. */
  fieldsUnseen?: string[];
}

/** The counts of a verification, every object together. */
export interface MaskingVerifiedTotals {
  kept: number;
  verified: number;
  /** Values left: a record and a field, counted once each. */
  valuesLeft: number;
  /** Values found elsewhere: a record and a text field, counted once each. */
  foundElsewhere: number;
  gone: number;
  notRead: number;
  /** Of a set of slices: records no slice holds — created during the run, or in a slice never taken. */
  notKept: number;
  /** Lines of field history still holding a value of a masked field, for the records verified. */
  historyLeft: number;
}

/**
 * What the field history of one object still holds of the masked values: a
 * masking writes the value it masks into the history of a tracked field, as
 * its old value.
 */
export interface MaskingHistoryLeft {
  objectApiName: string;
  /** The history object read: `ContactHistory`, `X__History`. */
  historyObject?: string;
  /** Lines still holding a value of a masked field, for the records verified. */
  left?: number;
  /** The object keeps no field history at all. */
  notTracked?: true;
  /** Why it was not read, as a code: the org refused, or the bound of requests came first. */
  unread?: string;
}

/** What a verification read of the org, and how long it took. */
export interface MaskingVerifiedReads {
  /** Requests sent: a describe of each object, then the reads by Id. */
  requests: number;
  /** The most it would send. */
  maxRequests: number;
  /** Whether it stopped there, records left unread. */
  stoppedAtBound: boolean;
  durationMs: number;
}

/** Of a set of slices, its slices as the verification read them. */
export interface MaskingVerifiedSlices {
  /** Slices whose kept values were read. */
  read: number;
  /** Slices restored since: their values were put back on purpose, and were not read. */
  restored: number;
  /** Slices never backed up: nothing was kept of them to compare. */
  notTaken: number;
}

/**
 * A verification of a masking, as the page and the command line are given it.
 * The org is named as the page names it; its record Ids are the page's alone.
 */
export interface MaskingVerification {
  /** This verification, by which its attestation is asked for. */
  verificationId: string;
  /** The snapshot or the set of slices whose kept values were compared. */
  backupId: string;
  from: MaskingVerifiedFrom;
  /** The org, by the name and the type the page shows it under. */
  org: { name: string; type?: string };
  /** The template the masking ran with, when known. */
  template?: { id?: string; name: string };
  rules: MaskingVerifiedRule[];
  /** When the values were kept: the snapshot taken, or the set begun. */
  keptAt?: string;
  /** The masking run, when the snapshot names it. */
  runId?: string;
  objects: MaskingVerifiedObject[];
  totals: MaskingVerifiedTotals;
  reads: MaskingVerifiedReads;
  slices?: MaskingVerifiedSlices;
  verdict: MaskingVerdict;
  verifiedAt: string;
  /**
   * What the field history of the masked records still holds of their
   * values, per object; null when it was not read.
   */
  history: MaskingHistoryLeft[] | null;
}

/** The format an attestation is written in. */
export type MaskingAttestationFormat = 'markdown' | 'json';
