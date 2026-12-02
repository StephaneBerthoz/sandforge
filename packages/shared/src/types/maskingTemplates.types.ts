import type {
  SavedTemplateMethod,
  SavedTemplateRuleConfig,
} from '../constants/saved-anonymization-templates.js';
import type { ApiName, ISODateString } from './common.types.js';
import type { HiddenClassifiedField, PiiInventoryField } from './dataops.types.js';

/**
 * The rule a DataOps masking would give a personal field, as a template's rule
 * carries it: a method, and the setting that method needs. Proposed by the
 * host from the field's type, name and what the detector said of it; nothing
 * is saved before a person reads it in the template editor.
 */
export interface SuggestedMaskingRule {
  ruleType: SavedTemplateMethod;
  config?: SavedTemplateRuleConfig;
}

/**
 * One rule of a masking template file: the `Object.Field` it masks, its
 * method, and that method's setting. No description and no salt: the rules
 * of the file are read as they are by `sandforge dataops --rules`, by a
 * `masking:` set of `sandforge.yaml`, whose keys are held strict, and by the
 * panel's import.
 */
export interface MaskingTemplateFileRule {
  fieldPattern: string;
  ruleType: SavedTemplateMethod;
  config?: SavedTemplateRuleConfig;
}

/** A masking template as a file holds it: `{ "name", "rules" }`, what the save request carries. */
export interface MaskingTemplateFile {
  name: string;
  rules: MaskingTemplateFileRule[];
}

/** One object a masking template masks, as the read of what it leaves found it. */
export interface MaskingTemplateGapScan {
  status: 'scanned';
  objectApiName: ApiName;
  label: string;
  /** Records the inventory's sample read. */
  sampled: number;
  /** Personal fields the inventory found on the object, those the template masks included. */
  personal: number;
  /** The personal fields no rule of the template masks, as the inventory lists them. */
  uncovered: PiiInventoryField[];
  /** The org refused the sample: the fields named from their names and types stand unconfirmed. */
  sampleError?: string;
  /**
   * The org refused the read of how it classifies the fields in Setup: what
   * is named comes from the detector alone.
   */
  classificationError?: string;
  /**
   * The fields the org classifies as personal that field-level security hides
   * from the connected user and that no rule names: never read, given no rule
   * — a rule cannot mask them until the user can read and edit them.
   */
  hiddenClassified?: HiddenClassifiedField[];
}

/** An object of the template the read could not describe. */
export interface MaskingTemplateGapFailure {
  status: 'failed';
  objectApiName: ApiName;
  message: string;
}

/**
 * What `dataops:anonymize:gaps` answers: of the objects a template masks in
 * the org, the personal fields it leaves in clear. A read only: the
 * inventory's describe and sample, counts and field names, never a value.
 */
export interface MaskingTemplateGaps {
  orgId: string;
  templateId: string;
  scannedAt: ISODateString;
  /** Records the sample read per object, at most. */
  sampleSize: number;
  objects: Array<MaskingTemplateGapScan | MaskingTemplateGapFailure>;
  /** Objects of the template past what one read takes, left unread and named. */
  notRead: ApiName[];
  /**
   * The rules a copy of the template adds, one per field it leaves that a run
   * can write, each with the method proposed for it.
   */
  proposed: MaskingTemplateFileRule[];
  /** Requests the read sent to the org: a describe and the sample's queries per object. */
  requests: number;
}
