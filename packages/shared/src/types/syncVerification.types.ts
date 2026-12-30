import type { ApiName } from './common.types.js';
import type { ForgeRunVerification } from './forge.types.js';
import type { MaskingPeopleNotRead } from './maskingVerification.types.js';

/**
 * What a Sync run wrote of one object, as its file names it: the records it
 * created, and those of the target it wrote over, an update or an upsert
 * that found its record. Both are read back.
 */
export interface SyncVerifiedWrites {
  objectApiName: string;
  created: number;
  updated: number;
}

/** One field the target holds otherwise than the run wrote it, and on how many records compared. */
export interface SyncRewrittenField {
  field: string;
  records: number;
}

/** One text a run that anonymized wrote, and on how many records compared a name of the source is in it. */
export interface SyncNamesLeft {
  field: string;
  records: number;
}

/**
 * What the comparison of a sample of one object's records with their source
 * records found: each read in both orgs, the source's put through the run's
 * mappings, transformations and add-ons, and compared field by field with
 * what the target holds. Counts and field names alone, never a value.
 */
export interface SyncRewrittenObject {
  objectApiName: string;
  /** The records compared: neither changed since the run in the target, nor since it began in the source. */
  compared: number;
  /** Of the sample, those the source changed since the run began: not compared. */
  sourceChanged: number;
  /** Of the sample, those changed in the target since the run: not compared. */
  targetChanged: number;
  /** Of the sample, those no longer in the source: not compared. */
  notInSource: number;
  /**
   * Of the sample, those the target no longer holds — deleted since the run,
   * in its recycle bin or not —: not compared. Absent when there are none.
   */
  notInTarget?: number;
  /** The fields the target holds otherwise than the run wrote them, with how many records each. */
  fields: SyncRewrittenField[];
  /**
   * The fields the run anonymized (`SyncAnonymizationReport.fields`), left
   * out of the comparison: they hold the run's pseudonyms, not the source's
   * values. Absent when it anonymized none of the object's.
   */
  anonymized?: string[];
  /**
   * The short texts the run read for the personal data they hold
   * (`shortTexts` of its anonymization), left out of the comparison too and
   * said apart from `anonymized`: most hold what the source holds, some what
   * the run replaced there. Absent when it read none of the object's.
   */
  shortTexts?: string[];
  /**
   * Of the fields and texts the run anonymized, those that still hold, on a
   * record compared, a name the source's text held: whole, or half of one, a
   * real first name in front of a made-up last one. The verdict is partial
   * then. Absent when none was found.
   */
  namesLeft?: SyncNamesLeft[];
  /**
   * Those that hold words that may be such a name, or say something else:
   * for someone to read, and counted in no verdict. Absent when none does.
   */
  namesToRead?: SyncNamesLeft[];
  /**
   * Set when `fields` names some and nothing says whether the run anonymized
   * them itself: verified from a file kept before files named the fields a
   * run anonymizes, with no summary and no history entry of it. The target
   * rewrote them, or they hold the run's pseudonyms.
   */
  anonymizationUnknown?: true;
  /** Why the object's records could not be compared, when they could not. */
  unchecked?: string;
  /**
   * Set beside `unchecked` when an org did not answer the read, and may once
   * asked again: the verification is partial then.
   */
  mayPass?: true;
}

/** Email addresses and phone numbers someone can be reached at, in one field of the run's records. */
export interface SyncReachableField {
  objectApiName: string;
  field: string;
  /** The values someone can be reached at. */
  values: number;
}

/**
 * The email addresses and phone numbers the run's records hold in the fields
 * it wrote that someone can be reached at: none expected, the run having
 * written each under `.invalid` or as a fictional number, unless it kept
 * them as the source holds them.
 */
export interface SyncContactPointsVerified {
  /**
   * Whether the run kept them as the source holds them
   * (`keepContactPoints`): reachable ones are then expected. Absent when
   * nothing says, read as not kept.
   */
  kept?: boolean;
  /** The records whose contact points were read. */
  records: number;
  /** The values someone can be reached at, every field together. */
  reachable: number;
  /** Per object and field, those values. */
  fields: SyncReachableField[];
  /** Why they could not all be read, when they could not. */
  unchecked?: string;
}

/**
 * What the verification of a Sync run found (`SyncRunVerifier`): Forge's
 * verification of what a run wrote — presence, recycle bin included; the
 * lookups of a sample against the source; the records changed since the
 * run; what the run's user created besides in its window; read until two
 * readings agree — over what the run created and what it wrote over, with
 * what the target's automation rewrote on a sample, and the contact points
 * someone can be reached at.
 */
export interface SyncRunVerification extends ForgeRunVerification {
  /**
   * What the records alone come to — there, their lookups, read until two
   * readings agree — before the contact points and the names left in texts:
   * `verdict` is partial too when a value someone can be reached at is one
   * the run should have written unreachable, or could not be read, and when a
   * text it anonymized still holds a name of the source.
   */
  recordsVerdict: ForgeRunVerification['verdict'];
  /** Per object, what the run created and wrote over. */
  writes: SyncVerifiedWrites[];
  /** Per object, what the comparison with the source found. */
  rewritten: SyncRewrittenObject[];
  /**
   * Why no record was compared with its source, when none was: the run kept
   * no record of where each came from, or the source could not be read.
   */
  rewrittenUnchecked?: string;
  /**
   * The people the records compared point at whose name the source did not
   * give, and so looked for in no text: the verification is partial when it
   * did not answer their read (`mayPass`). Absent when it gave every one, or
   * when the run anonymized no text of theirs.
   */
  peopleNotRead?: MaskingPeopleNotRead[];
  /** The contact points of the run's records someone can be reached at. */
  contactPoints: SyncContactPointsVerified;
  /**
   * Per object, the fields a run that anonymized wrote as the source holds
   * them though they are personal, or hold personal data: what it matched on,
   * and the keys of the target. Compared with the source, they are the same:
   * the verdict says nothing of them. Absent when it left none.
   */
  leftAsRead?: Record<ApiName, ApiName[]>;
}
