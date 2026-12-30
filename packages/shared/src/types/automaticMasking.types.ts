/**
 * The rules of the automatic masking template ("Recognized personal fields",
 * `tpl-auto-personal`), as a run plans them in an org: read from the
 * personal-data inventory and the org's classification of the objects it
 * masks, never written down as a template. Names of objects and fields,
 * methods and counts: no value read in the org.
 */
export interface AutomaticMaskingPlan {
  /** The objects the rules mask, as the run reads them. */
  objects: string[];
  /**
   * The run named no object: those are the objects the templates that ship
   * mask, the tasks and events of these people, and the objects of which the
   * org classifies a field.
   */
  defaultObjects: boolean;
  /** Each rule: the field, as `Object.Field`, and its method. */
  rules: Array<{ fieldPattern: string; ruleType: string }>;
  /**
   * The fields the org classifies as personal that the connected user cannot
   * see: not read, so not masked.
   */
  hidden: Array<{ objectApiName: string; fieldApiName: string }>;
  /**
   * The first or the last names of people the connected user cannot see,
   * whatever the org classifies: not masked, and a text may still say them.
   * Absent when there is none.
   */
  hiddenNames?: Array<{ objectApiName: string; fieldApiName: string }>;
  /**
   * The checkboxes that say what a person chose, an opt-out, a refusal or a
   * consent, left as they are: unticked, the record would say they chose
   * otherwise. Absent when there is none.
   */
  optOuts?: Array<{ objectApiName: string; fieldApiName: string }>;
  /**
   * The objects an admin added whose records are people by their own fields, a
   * first or last name, a birthdate, a private email or phone: their `Name` is
   * replaced as a person's whole name.
   * Absent when there is none.
   */
  personObjects?: string[];
  /**
   * The texts of one line a write finds records by, an External ID or a field
   * the org holds unique: left as they are, whatever they hold, and read by
   * the verification of the masking. Absent when there is none.
   */
  keysLeft?: Array<{ objectApiName: string; fieldApiName: string }>;
  /**
   * The encrypted texts of one line the org shows the user masked, without
   * View Encrypted Data: left as they are, as nothing says what they hold.
   * Absent when there is none.
   */
  encryptedLeft?: Array<{ objectApiName: string; fieldApiName: string }>;
  /** Personal fields found that no run may write: a formula, a field the user may not edit. */
  unwritable: Array<{ objectApiName: string; fieldApiName: string }>;
  /** The objects the org would not describe or read: nothing of them is masked. */
  unread: Array<{ objectApiName: string; message: string }>;
  /** The objects whose classification the org did not let the run read: the detector alone named their fields. */
  classificationRefused: Array<{ objectApiName: string; message: string }>;
  /**
   * With no object named: the objects added because the org classifies at
   * least one of their fields, beside those the templates that ship mask, and
   * that the rules mask a field of. Absent when none was added.
   */
  classifiedObjects?: string[];
  /**
   * With no object named: the objects added because the org classifies a
   * field of them that no rule masks, and why — their classified fields are
   * hidden from the connected user, no run may write their personal fields,
   * or the org would not read them. Absent when there is none.
   */
  classifiedObjectsUnmasked?: Array<{
    objectApiName: string;
    reason: 'hidden' | 'unwritable' | 'unread';
  }>;
  /**
   * With no object named: why the objects the org classifies a field of could
   * not be searched; the run masks the shipped objects alone.
   */
  classifiedObjectsUnread?: string;
  /**
   * With no object named: the other objects of the org that hold records and a
   * personal field this masking covers, which it leaves as they are, the
   * largest first. Absent when there is none.
   */
  otherObjects?: OtherPersonalObject[];
  /** How many more objects of the org hold records, their fields not looked at. */
  otherObjectsNotRead?: number;
  /**
   * With no object named: how many users the org has, by its own figure, whom
   * no masking writes: their record is what they sign in with.
   */
  users?: number;
  /** Why they were not looked for: the org's words, the bound of requests (`MAX_REQUESTS`), or {@link NO_FIGURES}. */
  otherObjectsUnread?: string;
  /** The Tooling requests the classification took. */
  toolingRequests: number;
  /** When the org gave them, an ISO date; absent of those a run kept (`frozen`). */
  readAt?: string;
  /**
   * The rules are those of the run this one resumes, kept with where it
   * stopped: a resume masks with the rules it started with.
   */
  frozen?: true;
}

/** An object of the org a masking of everything recognized leaves as it is, though it holds personal fields. */
export interface OtherPersonalObject {
  objectApiName: string;
  /** The org's own figure of its records, approximate. */
  records: number;
  /** Salesforce lets no one change its records, whatever its describe says. */
  neverChanged?: true;
}

/** The code of an org that answers no figure of its records, by which its other objects are looked for. */
export const NO_FIGURES = 'NO_FIGURES';
