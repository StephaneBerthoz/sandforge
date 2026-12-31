/**
 * What a verification of a masking finds: the records a masking wrote over,
 * read again from the org and set against the values kept before it — the
 * snapshot the run took (Keep the values first), or the slices of a run in
 * slices — and what an attestation of it says. A Forge clone that anonymized
 * is verified the same way, its copies read in the target and set against
 * their source records, read again in the source by Id.
 *
 * Counts, object and field names only, beside the Ids of the records that
 * still hold a value: those go to the page, which opens them, and never into
 * an attestation. No value read from the org is in any of it.
 */

import type { RunAnonymizationMode } from '../utils/anonymization-mode.js';
import type { MaskingTiedVerified } from './tiedRecords.types.js';

/**
 * Where the kept values come from: the snapshot of one run, a set of slices,
 * or, for a Forge clone, its source org, read again by the source ids the
 * run's id map keeps.
 */
export type MaskingVerifiedFrom = 'snapshot' | 'slices' | 'clone';

/**
 * Of a clone, why the copies of an object were not read: the run may have
 * anonymized fields of it as it wrote them, by what its detector named on an
 * object no node of its graph knew the fields of, and its record — kept
 * before a run named those — does not say which. Nothing of it is compared.
 */
export const FIELDS_NOT_RECORDED = 'FIELDS_NOT_RECORDED';

/**
 * Why the records of an object, or of a slice of it, were not compared: the
 * values the masking wrote over are not on this machine.
 */
export const NOT_ON_THIS_MACHINE = 'NOT_ON_THIS_MACHINE';

/**
 * What a verification concludes: `clean`, every record kept was read and none
 * holds a value it held before; `left`, some still hold one, in the masked
 * field, elsewhere in the record, or in the field history — of a clone, or a
 * contact point that still reaches someone; `incomplete`, none was found but
 * some records were not read — gone since, past the bound, refused —, no copy
 * of some was kept, so the run left them or nothing says what it wrote over,
 * the history was not read, or, of a clone, the source no longer gives a
 * record back or changed it since the run.
 */
export type MaskingVerdict = 'clean' | 'left' | 'incomplete';

/**
 * How a value kept from a masked field was found elsewhere in its record; of
 * a clone, `company`, the name of a company the record is tied to.
 */
export type MaskingFoundAs = 'email' | 'phone' | 'name' | 'company';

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
   * it keeps, text a redaction found nothing in, a number of the range kept
   * for fiction a clone keeps as its source holds it, a checkbox a clone
   * unticks that its source held unticked. Not a value left, and not looked
   * for elsewhere.
   */
  asItsRuleWrites: number;
  /**
   * Of a clone, those of `asItsRuleWrites` whose source already held a number
   * of the range kept for fiction (+33 6 39 98 …), copied as it is: a value of
   * the source the copy holds, and nobody's. Absent for none.
   */
  alreadyFictional?: number;
  /** Ids of the records with a value left, the first ones: for the page, never an attestation. */
  leftIds?: string[];
}

/** A text field of an object in which records still hold a value kept from a masked field. */
export interface MaskingFoundElsewhere {
  fieldApiName: string;
  /** What was found: an address, a number by its last digits, a full name, a company's name. */
  as: MaskingFoundAs;
  /** Records it was found on. */
  records: number;
  /** Ids of those records, the first ones: for the page, never an attestation. */
  ids?: string[];
}

/**
 * What a text to read again holds: `sender`, the name whoever wrote in gave,
 * on a web form or as an email's sender; `words`, words that may be the name of
 * someone anonymized and say something else as well, or their name in a link;
 * `number`, a number of someone, in a text a run that anonymizes everything went over.
 */
export type MaskingToReadAs = 'sender' | 'words' | 'number';

/**
 * A text field that may hold a person's name or a number of someone, for
 * someone to read again: no value left, and nothing the verdict counts.
 * - `sender`: in a clone's copies that are not about their message, the name
 *   whoever wrote in gave, when no address given with it says it is theirs.
 *   The run leaves it there on purpose, "Microsoft Teams" is a tool in the
 *   other texts.
 * - `words`: a first and a last name that a sentence may say too, "please mark
 *   stone", or a first or a last name alone that is a word or a town as well,
 *   on a record about its person; and a name in a link, which is left as it was,
 *   "www.lindqvist-plumbing.example".
 * - `number`: a social security, identity, card or bank account number, or a
 *   phone, that no field of the record held: typed since, or left there by a
 *   version that did not read it. A run that anonymizes everything replaces it.
 */
export interface MaskingToReadAgain {
  fieldApiName: string;
  as: MaskingToReadAs;
  /** Records it was found on. */
  records: number;
  /** Ids of those records, the first ones: for the page, never an attestation. */
  ids?: string[];
}

/** What a contact point that still reaches someone was found as. */
export type MaskingReachableAs = 'email' | 'phone';

/**
 * An email or a phone field of a clone's copies that still reaches someone:
 * an address on a domain somebody may hold, a number of no range kept for
 * fiction. Counted on the fields the run anonymized, and on every such field
 * when it neutralized the contact points.
 */
export interface MaskingReachable {
  fieldApiName: string;
  as: MaskingReachableAs;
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
  /**
   * Why records of it were not read, as a code, when the org refused the read;
   * of a clone, {@link FIELDS_NOT_RECORDED} when its run's record does not
   * name the fields it anonymized of it.
   */
  notReadCode?: string;
  /**
   * Of a snapshot, the records its run left as they were, as the snapshot
   * holds no copy of them: they were not masked. Absent when there are none.
   */
  notKept?: number;
  /** The masked fields, compared. */
  fields: MaskingVerifiedField[];
  /** Where values kept from the masked fields were found in other text fields. */
  elsewhere: MaskingFoundElsewhere[];
  /** Text fields of the object read for values found elsewhere. */
  textFields: number;
  /**
   * Masked fields the org no longer shows the user, or shows it masked, a
   * classic encrypted field read without View Encrypted Data: not compared.
   */
  fieldsUnseen?: string[];
  /**
   * The text fields no rule of the masking names that the org shows masked,
   * without View Encrypted Data, and that hold a value on a record read: none
   * was looked for there, and the verification is never clean then. One empty
   * on every record is not named. Absent when there is none.
   */
  textsNotRead?: string[];
  /**
   * Of a clone, fields it was to anonymize that the target does not have, or
   * does not show the user: no copy was written with one, and there is
   * nothing of them to compare. Their values are looked for in the other
   * texts of the copies as the others are.
   */
  fieldsNotWritten?: string[];
  /**
   * Of a clone, the personal fields its run was to anonymize and did not, and
   * that a copy holds as its source does: the graph it was handed did not name
   * them, or named them and selected none on any object, or, in the mode
   * `everything` of a version before 1.96.0, left them without saying who had.
   * Their values are counted as left.
   */
  fieldsNotAnonymized?: string[];
  /**
   * Of a clone, its records whose source was modified after the run began:
   * compared all the same, a value the source no longer holds is not found.
   */
  changedInSource?: number;
  /** Of a clone, its records the source no longer gives back by Id: not compared. */
  sourceGone?: number;
  /** Of a clone, the contact points of its copies that still reach someone. */
  reachable?: MaskingReachable[];
  /**
   * Of a masking and of a clone that anonymized everything, the text fields
   * for someone to read again; absent for none.
   */
  toReadAgain?: MaskingToReadAgain[];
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
  /**
   * Records no copy of was kept: of a set of slices, those no slice holds —
   * created during the run, or in a slice never taken; of a snapshot, those
   * its run left as they were for it.
   */
  notKept: number;
  /** Lines of field history still holding a value of a masked field, for the records verified. */
  historyLeft: number;
  /**
   * Posts of the feed still holding one, for the records verified: Salesforce
   * writes the value before and the one after of a followed field in a post.
   * Absent where no feed was read.
   */
  feedLeft?: number;
  /** Of a clone: records whose source changed since the run began. */
  changedInSource?: number;
  /** Of a clone: records the source no longer gives back. */
  sourceGone?: number;
  /** Of a clone: contact points that still reach someone, a record and a field counted once each. */
  reachable?: number;
  /** Texts to read again, once per record, field and kind; absent for none. */
  toReadAgain?: number;
  /** Of a clone: numbers already fictional in the source, copied as they are; absent for none. */
  alreadyFictional?: number;
}

/**
 * What the field history of one object still holds of the masked values: a
 * masking writes the value it masks into the history of a tracked field, as
 * its old value. Or what its feed holds of them, in an entry of its own, where
 * the org follows the object.
 */
export interface MaskingHistoryLeft {
  objectApiName: string;
  /** The history object read: `ContactHistory`, `X__History`; of a feed, `ContactFeed`. */
  historyObject?: string;
  /** Set of the object's feed: what is left is posts, not lines. */
  feed?: true;
  /** Lines still holding a value of a masked field, for the records verified. */
  left?: number;
  /** Of the posts left, those people commented on; absent when none is. */
  commented?: number;
  /** The object keeps no field history at all. */
  notTracked?: true;
  /** Why it was not read, as a code: the org refused, or the bound of requests came first. */
  unread?: string;
}

/**
 * What the field history or the feed of the records of one object a run wrote
 * made-up values over still hold of the fields it replaced, counted as the
 * run ended.
 */
export interface WrittenOverHistoryLeft extends MaskingHistoryLeft {
  /** The run wrote over more records than it counted for: there are at least `left`. */
  atLeast?: true;
}

/** What a verification read of the org, and how long it took. */
export interface MaskingVerifiedReads {
  /** Requests sent, as the org counts them: a describe of each object, the reads by Id, and what connected to it. */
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
  /**
   * Of a set stopped before its end, the objects it did not read to their
   * last record, with how many no slice holds when the run had counted them:
   * they were not masked, and the verdict is never clean.
   */
  notReached?: Array<{ objectApiName: string; records?: number }>;
  /**
   * The objects read to their end whose records created meanwhile, in a range
   * a slice had masked or past the last, were not counted: any such record
   * was not masked, and the verdict is never clean.
   */
  lateNotCounted?: string[];
}

/** The code of those read, or kept, past the most names a verification holds at once. */
export const PAST_THE_NAMES_HELD = 'PAST_THE_NAMES_HELD';

/**
 * People the records of a verification point at — by a lookup, or by a
 * relation such as `CaseContactRole` — whose names could not be read, and so
 * were looked for in no text: a contact the user does not see, a last name
 * hidden from them. So is an account, for the company it is.
 */
export interface MaskingPeopleNotRead {
  /** The object of these people or companies, or the relation that would have named them. */
  objectApiName: string;
  /** Why, as a code: the org's, or {@link PAST_THE_NAMES_HELD}. */
  code: string;
  /** How many of them; absent of those a read refused would have named. */
  people?: number;
  /** The objects of the records that point at them. */
  from: string[];
  /** Set when the org did not answer the read, and may once asked again: not one it refuses the user. */
  mayPass?: true;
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
  /** Of a clone, the org it was copied from, whose records the copies are set against. */
  source?: { name: string; type?: string };
  /**
   * Of a clone, what it anonymized: `everything` or `standard`. A masking
   * says it by its template.
   */
  anonymizationMode?: RunAnonymizationMode;
  /**
   * Of a clone that anonymized everything, how many names whoever wrote in
   * gave were looked for in the texts about their own message alone, as the
   * run did (`NamesInTexts.sendersApart`); absent for none.
   */
  sendersApart?: number;
  /**
   * Of a clone that anonymized everything, or of a masking that replaced every
   * personal field, the people its records point at whose names could not be
   * read: a text may still hold one, so the verdict is never clean. Absent
   * when every one was looked for.
   */
  peopleNotRead?: MaskingPeopleNotRead[];
  /**
   * Of a clone that anonymized everything, set when it kept the same owners in
   * the target: no text was read for the names of users.
   */
  ownersKept?: true;
  /** The template the masking ran with, when known. */
  template?: { id?: string; name: string };
  rules: MaskingVerifiedRule[];
  /** When the values were kept: the snapshot taken, or the set begun. */
  keptAt?: string;
  /** The masking run, when the snapshot names it. */
  runId?: string;
  /**
   * Of a snapshot whose run did not say, with it, every record it left as it
   * was: stopped before its end, not able to look for those created while it
   * went, or its store took no more. Some may hold their values and be counted
   * nowhere here: the verdict is never clean.
   */
  leftUnsaid?: true;
  /**
   * Of a masking of everything that a resume carried on, the fields personal
   * in the org since it began, each `Object.Field`: a resume masks with the
   * rules the run began with, and left them as they were. Absent when none.
   */
  recognizedSince?: string[];
  /** Set when the resume could not tell them all: any other such field kept its values. */
  recognizedSinceUnread?: true;
  objects: MaskingVerifiedObject[];
  totals: MaskingVerifiedTotals;
  reads: MaskingVerifiedReads;
  slices?: MaskingVerifiedSlices;
  verdict: MaskingVerdict;
  verifiedAt: string;
  /**
   * What the field history of the masked records, and their feed, still hold
   * of their values, per object; null when it was not read.
   */
  history: MaskingHistoryLeft[] | null;
  /**
   * Of a masking, the records of other objects tied to those it masked, read
   * for the addresses, the numbers and the names it took away: no rule named
   * them, so the verdict does not count them, and it is never said without
   * them. Empty when none is tied; absent of a clone, and of a verification
   * that did not look.
   */
  tied?: MaskingTiedVerified[];
  /**
   * The objects the org does not follow in the feed now: the posts made of
   * their changes while it did, if any, were not read, which the verdict does
   * not say. Absent when it follows each, or when the history was not read.
   */
  feedsNotFollowed?: string[];
}

/** The format an attestation is written in. */
export type MaskingAttestationFormat = 'markdown' | 'json';
