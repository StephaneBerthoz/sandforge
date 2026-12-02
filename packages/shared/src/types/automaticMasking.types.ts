/**
 * The rules of the automatic masking template ("Every personal field",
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
   * mask. An object the org classifies elsewhere is masked once named.
   */
  defaultObjects: boolean;
  /** Each rule: the field, as `Object.Field`, and its method. */
  rules: Array<{ fieldPattern: string; ruleType: string }>;
  /**
   * The fields the org classifies as personal that the connected user cannot
   * see: not read, so not masked.
   */
  hidden: Array<{ objectApiName: string; fieldApiName: string }>;
  /** Personal fields found that no run may write: a formula, a field the user may not edit. */
  unwritable: Array<{ objectApiName: string; fieldApiName: string }>;
  /** The objects the org would not describe or read: nothing of them is masked. */
  unread: Array<{ objectApiName: string; message: string }>;
  /** The objects whose classification the org did not let the run read: the detector alone named their fields. */
  classificationRefused: Array<{ objectApiName: string; message: string }>;
  /** The Tooling requests the classification took. */
  toolingRequests: number;
  /**
   * The rules are those of the run this one resumes, kept with where it
   * stopped: a resume masks with the rules it started with.
   */
  frozen?: true;
}
