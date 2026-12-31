import {
  contactPointOf,
  personalNumberOf,
  type ErasureMethod,
  type HiddenClassifiedField,
  type OrgFieldClassification,
  type PersonalNumberKind,
  type PiiClassification,
  type PiiDetectionMethod,
  type SubjectIdentifierKind,
} from '@sandforge/shared';

import { inTurn } from '../../core/common/recordByRecord.js';
import type { ClassifiedField } from '../../core/precheck/fieldClassification.js';
import type { FieldDescribe, PIIDetector, PIIField } from '../../core/precheck/PIIDetector.js';
import { PERSONA_FIELD_MAP } from '../autopilot/SmartAnonymizer.js';
import type { DescribedField, DescribedObject } from './DataQualityScanner.js';
import { isCheckbox, personalCheckboxesOf } from './personalCheckboxes.js';
import { asItReads } from './textAsRead.js';

/**
 * Which fields of a record hold a person's data, what a subject search looks
 * for in each, and how an erasure overwrites it: the rules the inventory, the
 * search and the erasure share, so the three never disagree about a field.
 */

/**
 * Types whose value says something about a person: text, a number, a date, a
 * picked value. A checkbox holds a flag and a lookup a pointer, so neither is
 * listed, searched or overwritten — the detector names `HasOptedOutOfEmail`
 * from its label, and there is no address in it. A checkbox that says what
 * someone is, a disability declared, is listed apart, where a run unticks it
 * ({@link untickedFieldsOf}). Compound fields (an address,
 * a location) are read and written through their parts.
 */
const VALUE_TYPES = new Set([
  'string',
  'textarea',
  'email',
  'phone',
  'url',
  'encryptedstring',
  'picklist',
  'multipicklist',
  'combobox',
  'date',
  'datetime',
  'int',
  'long',
  'double',
  'currency',
  'percent',
]);

/** Types whose value is text, the only values the detector reads content in. */
const TEXT_TYPES = new Set(['string', 'textarea', 'email', 'phone', 'url', 'encryptedstring']);

/** The parts a person's name is written through where the name itself cannot be. */
const NAME_PARTS = ['FirstName', 'MiddleName', 'LastName'];

/** Whether a value read from a record says anything: not null, not blank, not an unticked checkbox. */
export function isFilledValue(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  return typeof value !== 'string' || value.trim() !== '';
}

/** Whether a field holds a value about the record rather than a flag or a pointer. */
export function holdsValue(field: Pick<DescribedField, 'type'>): boolean {
  return VALUE_TYPES.has(field.type);
}

/** Whether a field holds text the detector can read content in. */
export function holdsText(field: DescribedField): boolean {
  return TEXT_TYPES.has(field.type);
}

/** The detector's words for how it found a field, in the inventory's. */
const DETECTED_BY: Record<PIIField['detectionMethod'], PiiDetectionMethod> = {
  name_pattern: 'name',
  type_analysis: 'type',
  content_pattern: 'content',
};

/** A field the detector names, or the org classifies, with what each said about it. */
export interface PersonalDataField {
  field: DescribedField;
  classification: PiiClassification;
  detectedBy: PiiDetectionMethod;
  pattern: string;
  /** How the org classifies the field in Setup, when it does. */
  orgClassification?: OrgFieldClassification;
  /**
   * In the mode `everything`, a person's number held as a number
   * (`isPersonalNumber`): replaced by a made-up one, which the mode
   * `standard` empties where the detector names the field.
   */
  personalNumber?: true;
}

/** The pattern a field only the org's classification names is listed under. */
export const CLASSIFICATION_PATTERN = 'org_classification';

/** The pattern a checkbox that says something of a person is listed under. */
export const CHECKBOX_PATTERN = 'personal_checkbox';

/** A described field in the shape the detector reads. */
function toDetectorField(field: DescribedField): FieldDescribe {
  return { apiName: field.name, label: field.label, type: field.type };
}

/** Whether a person or an integration writes the field, rather than the org. */
export function isWrittenByPeople(field: DescribedField): boolean {
  return field.createable === true || field.updateable === true;
}

/**
 * A record as the detector reads its values: only the fields people write.
 * The org's own values — a photo URL, an id — are strings of capitals and
 * digits that the detector's bank-account pattern takes for an IBAN: measured
 * on a sandbox, `PhotoUrl` read as one on every contact sampled. A
 * text is read in every form it writes an address or a number in, one a link
 * escapes among them (`textAsRead.ts`): a run that anonymizes everything
 * replaces it there.
 */
function valuesPeopleWrote(
  fields: readonly DescribedField[],
): (record: Readonly<Record<string, unknown>>) => Record<string, unknown> {
  const written = fields.filter((f) => holdsValue(f) && isWrittenByPeople(f)).map((f) => f.name);
  return (record) => {
    const values: Record<string, unknown> = {};
    for (const name of written) {
      const value = record[name];
      values[name] = typeof value === 'string' ? asItReads(value) : value;
    }
    return values;
  };
}

/**
 * The fields of `fields` the pre-flight detector names: from their API names,
 * labels and types, and — given records — from the values people wrote in
 * them. Only fields that hold a value are put to it.
 *
 * @param detector - The detector the Seed and Sync pre-flight runs.
 * @param objectApiName - The object the fields belong to.
 * @param fields - The object's described fields.
 * @param records - Records whose text values the detector reads, if any.
 */
export function detectPersonalData(
  detector: Pick<PIIDetector, 'detectPII'>,
  objectApiName: string,
  fields: readonly DescribedField[],
  records: ReadonlyArray<Record<string, unknown>> = [],
): PersonalDataField[] {
  return detectedIn(detector, objectApiName, fields, records.map(valuesPeopleWrote(fields)));
}

/**
 * The same, the process given back between two of the records: those of two
 * hundred emails of 60 KB held it 400 milliseconds in one go.
 */
export async function detectPersonalDataIn(
  detector: Pick<PIIDetector, 'detectPII'>,
  objectApiName: string,
  fields: readonly DescribedField[],
  records: ReadonlyArray<Record<string, unknown>>,
): Promise<PersonalDataField[]> {
  const read = valuesPeopleWrote(fields);
  const values = await inTurn(
    records,
    (record) => read(record),
    () => false,
  );
  return detectedIn(detector, objectApiName, fields, values ?? []);
}

/** The fields the detector names, from what people wrote in some records, if any. */
function detectedIn(
  detector: Pick<PIIDetector, 'detectPII'>,
  objectApiName: string,
  fields: readonly DescribedField[],
  values: Array<Record<string, unknown>>,
): PersonalDataField[] {
  const candidates = fields.filter(holdsValue);
  const byName = new Map(candidates.map((f) => [f.name, f]));
  const found = detector.detectPII(
    objectApiName,
    candidates.map(toDetectorField),
    values.length > 0 ? values : undefined,
  );
  return found.piiFields.flatMap((detection) => {
    const field = byName.get(detection.fieldApiName);
    return field
      ? [
          {
            field,
            classification: detection.classification,
            detectedBy: DETECTED_BY[detection.detectionMethod],
            pattern: detection.pattern ?? detection.detectionMethod,
          },
        ]
      : [];
  });
}

/**
 * The fields the detector names, each with how the org classifies it, and
 * after them the fields the org classifies that the detector does not name:
 * a custom field with a neutral name an admin put in GDPR. Only a field that
 * holds a value is added, as only those are put to the detector: a checkbox
 * or a lookup holds no one's data to list or overwrite.
 *
 * @param detected - What the detector named (`detectPersonalData`).
 * @param fields - The object's described fields.
 * @param classified - The fields the org's classification designates
 *   (`readOrgClassification`), by API name in lower case; none when it was
 *   not read.
 */
export function withOrgClassification(
  detected: readonly PersonalDataField[],
  fields: readonly DescribedField[],
  classified: ReadonlyMap<string, ClassifiedField> | undefined,
): PersonalDataField[] {
  if (classified === undefined || classified.size === 0) return [...detected];
  const named = new Set(detected.map((d) => d.field.name.toLowerCase()));
  const listed: PersonalDataField[] = detected.map((d) => {
    const org = classified.get(d.field.name.toLowerCase());
    return org ? { ...d, orgClassification: org.classification } : d;
  });
  for (const field of fields) {
    const key = field.name.toLowerCase();
    const org = classified.get(key);
    if (org === undefined || named.has(key) || !holdsValue(field)) continue;
    listed.push({
      field,
      classification: org.classification.classification,
      detectedBy: 'classification',
      pattern: CLASSIFICATION_PATTERN,
      orgClassification: org.classification,
    });
  }
  return listed;
}

/** The detector's pattern for each number of a person a field of numbers holds. */
const NUMBER_PATTERN: Readonly<Record<PersonalNumberKind, string>> = {
  phone: 'phone',
  identity: 'national_id',
  account: 'bank_account',
};

/**
 * The fields the detector names, and after them those the words of an API name
 * alone give to a person: a text for a phone number or an email address,
 * `Tel__c`, and a field of numbers that holds a phone or a number identifying
 * someone, `Mobile__c`, `NIR__c`, by the rules a clone reads them by
 * (`contactPointOf`, `personalNumberOf`), each under the detector's pattern
 * for what it holds. The detector reads labels, and names neither: an erasure
 * left both on the record it was asked to erase, and its plan did not say so;
 * then it wrote over them, and the inventory shown before it did not list
 * them. One the detector names by its values alone is said named: an erasure
 * does not take a run of digits in any text at its word ({@link planErasure}),
 * and does in `SMS_Number__c`.
 *
 * @param detected - What the detector named (`detectPersonalData`).
 * @param fields - The object's described fields.
 */
export function withFieldsNamedForAPerson(
  detected: readonly PersonalDataField[],
  fields: readonly DescribedField[],
): PersonalDataField[] {
  const named = new Set(
    detected.filter((d) => d.detectedBy !== 'content').map((d) => d.field.name),
  );
  const added = fields.flatMap((field): PersonalDataField[] => {
    if (named.has(field.name) || !holdsValue(field)) return [];
    const number = personalNumberOf(field.name, field.type, field);
    const pattern = number ? NUMBER_PATTERN[number] : contactPointOf(field.name, field.type);
    if (pattern === undefined) return [];
    const classification = number === 'account' ? 'PCI' : 'PII';
    return [{ field, classification, detectedBy: 'name', pattern }];
  });
  const byName = new Set(added.map((d) => d.field.name));
  return [...detected.filter((d) => !byName.has(d.field.name)), ...added];
}

/**
 * The checkboxes of an object that say something of a person and that a run
 * unticks, as the inventory lists a field: by the rule every module reads
 * (`personalCheckboxes`), what the person chose left out, an opt-out or a
 * consent, and one no write sets.
 *
 * @param objectApiName - The object.
 * @param fields - Its described fields.
 * @param classified - The fields the org classifies as personal, when read.
 */
export function untickedFieldsOf(
  objectApiName: string,
  fields: readonly DescribedField[],
  classified?: ReadonlyMap<string, ClassifiedField>,
): PersonalDataField[] {
  return personalCheckboxesOf(objectApiName, fields.filter(isWrittenByPeople), classified)
    .filter(({ optOut }) => !optOut)
    .map(({ field, classification, detection }) => {
      const org = classified?.get(field.name.toLowerCase());
      return {
        field,
        classification,
        detectedBy: detection ? DETECTED_BY[detection.detectionMethod] : 'classification',
        pattern: detection ? CHECKBOX_PATTERN : CLASSIFICATION_PATTERN,
        ...(org ? { orgClassification: org.classification } : {}),
      };
    });
}

/**
 * The checkboxes of an object that say what a person chose, an opt-out, a
 * refusal or a consent, which a run that unticks the others
 * ({@link untickedFieldsOf}) leaves as they are and names: they were left
 * with nothing said, and whoever read the list took the rest for all of them.
 *
 * @param objectApiName - The object.
 * @param fields - Its described fields.
 * @param classified - The fields the org classifies as personal, when read.
 */
export function choicesLeftOf(
  objectApiName: string,
  fields: readonly DescribedField[],
  classified?: ReadonlyMap<string, ClassifiedField>,
): DescribedField[] {
  return personalCheckboxesOf(objectApiName, fields.filter(isWrittenByPeople), classified)
    .filter(({ optOut }) => optOut)
    .map(({ field }) => field);
}

/**
 * The fields the org classifies as personal that the describe does not show
 * the connected user: field-level security hides them, or the describe leaves
 * them out. Read live, a custom field an admin put in GDPR, its read access not
 * given to the admin, was in `FieldDefinition` and nowhere else: an erasure
 * left it with nothing said. Such a field is never read, so never listed with
 * the others nor overwritten, and is named apart.
 *
 * @param fields - The object's described fields.
 * @param classified - The fields its classification designates, by API name
 *   in lower case; none when it was not read.
 */
export function hiddenClassifiedFields(
  fields: readonly Pick<DescribedField, 'name'>[],
  classified: ReadonlyMap<string, ClassifiedField> | undefined,
): HiddenClassifiedField[] {
  if (classified === undefined) return [];
  const shown = new Set(fields.map((f) => f.name.toLowerCase()));
  return [...classified]
    .filter(([key]) => !shown.has(key))
    .map(([, org]) => ({ fieldApiName: org.name, orgClassification: org.classification }));
}

/**
 * What a subject search looks for in a field: an address in an email field, a
 * number in a phone field — and in a text field whose name ends like one,
 * such as the Web Phone a case keeps as text. A text field that only mentions
 * one — `EmailBouncedReason` — is not searched. Only where the org lets
 * records be filtered on the field.
 */
export function searchKindOf(field: DescribedField): 'email' | 'phone' | undefined {
  if (field.filterable !== true) return undefined;
  if (field.type === 'email') return 'email';
  if (field.type === 'phone') return 'phone';
  if (field.type !== 'string') return undefined;
  if (/email(?:__p?c)?$/i.test(field.name)) return 'email';
  if (/phone(?:__p?c)?$/i.test(field.name)) return 'phone';
  return undefined;
}

/**
 * The field a subject search looks in for a person's name: the record's name
 * field, when the org lets records be filtered on it and does not number it
 * itself — a case number is no one's name.
 */
export function subjectNameField(object: DescribedObject): DescribedField | undefined {
  return object.fields.find(
    (f) =>
      f.nameField === true &&
      f.filterable === true &&
      f.autoNumber !== true &&
      (f.type === 'string' || f.type === 'textarea'),
  );
}

/** Every field of an object a subject search looks in, and for what. */
export function subjectSearchFields(
  object: DescribedObject,
): Array<{ field: DescribedField; kind: SubjectIdentifierKind }> {
  const found: Array<{ field: DescribedField; kind: SubjectIdentifierKind }> = [];
  for (const field of object.fields) {
    const kind = searchKindOf(field);
    if (kind) found.push({ field, kind });
  }
  const name = subjectNameField(object);
  if (name) found.push({ field: name, kind: 'name' });
  return found;
}

/**
 * The fields that make up a person's name on a record: the name field when it
 * can be written — an account's — and otherwise the first, middle and last
 * names it is composed from — a contact's, a lead's. The detector names none
 * of them, and an erasure that left the name would erase nothing.
 */
function nameFieldsOf(object: DescribedObject): DescribedField[] {
  const name = object.fields.find((f) => f.nameField === true && f.autoNumber !== true);
  if (name && name.updateable === true && holdsText(name)) return [name];
  return object.fields.filter((f) => NAME_PARTS.includes(f.name));
}

/** How an erasure overwrites one field. */
export interface ErasedField {
  field: DescribedField;
  method: ErasureMethod;
}

/** What an erasure writes on an object, and what it leaves. */
export interface ErasurePlan {
  /** The fields overwritten, and how. */
  fields: ErasedField[];
  /** Fields holding personal data the connected user may not write. */
  kept: DescribedField[];
}

/**
 * How an erasure overwrites a field: with a made-up value where the
 * anonymizer knows one of the kind (a name, an address, an email, a phone),
 * with nothing where the field may be empty, a checkbox unticked, and with the
 * anonymizer's opaque token where it may not. A made-up value keeps the record valid where a
 * validation rule or a required field would refuse an empty one.
 */
export function erasureMethodOf(field: DescribedField): ErasureMethod {
  if (PERSONA_FIELD_MAP[field.name] !== undefined) return 'fake';
  return field.nillable === true || isCheckbox(field) ? 'nullify' : 'fake';
}

/**
 * The detector's value patterns an erasure takes at their word: an email
 * address, a social security number. Its phone, card and bank-account
 * patterns match any long run of digits or of capitals and digits — measured
 * on a sandbox, company registration numbers read as phone numbers on every
 * account that had one — and an erasure acting on them would empty business
 * data. The inventory still lists what they find, with how many values match.
 */
const ERASED_CONTENT_PATTERNS = new Set(['email_content', 'ssn_content']);

/**
 * The fields an erasure overwrites on an object: those the detector names on
 * the records being erased — by name or type, or by an address or a social
 * security number in their values — and the person's name. A field the
 * connected user may not write is kept, and said to be. A formula or a number
 * the org assigns holds nothing of its own: it follows the fields it is
 * computed from.
 *
 * @param object - The object's describe.
 * @param detected - What the detector named on the records being erased, and
 *   the checkboxes to untick ({@link untickedFieldsOf}).
 */
export function planErasure(
  object: DescribedObject,
  detected: readonly PersonalDataField[],
): ErasurePlan {
  const seen = new Set<string>();
  const candidates: DescribedField[] = [];
  const trusted = detected.filter(
    (d) => d.detectedBy !== 'content' || ERASED_CONTENT_PATTERNS.has(d.pattern),
  );
  for (const field of [...trusted.map((d) => d.field), ...nameFieldsOf(object)]) {
    if (seen.has(field.name) || !(holdsValue(field) || isCheckbox(field))) continue;
    if (field.calculated === true || field.autoNumber === true) continue;
    seen.add(field.name);
    candidates.push(field);
  }
  const fields: ErasedField[] = [];
  const kept: DescribedField[] = [];
  for (const field of candidates) {
    if (field.updateable === true) fields.push({ field, method: erasureMethodOf(field) });
    else kept.push(field);
  }
  return { fields, kept };
}
