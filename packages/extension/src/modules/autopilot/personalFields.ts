/**
 * The personal fields of an Autopilot plan, found by the deterministic
 * detector every other module uses, and what a framework that anonymizes
 * expects and finds no rule for.
 *
 * The compliance profile was built from "PII fields detected by the AI
 * scanner" alone, and both the command line and the panel handed it none: run
 * for real with `--compliance gdpr` over leads, accounts and contacts, the
 * plan said `totalPiiFields: 0`, and a GDPR run would have copied every name,
 * email and phone as the source held them. The detector Frozen Dataset,
 * DataOps and Forge read fields with now gives the profile its detections
 * whenever a framework anonymizes; an AI scan, where one runs, adds to them
 * and never takes their place.
 */

import type {
  AnonymizationMethod,
  AnonymizationSummary,
  ApiName,
  AutopilotAnonymizationRule,
  AutopilotGraph,
  ComplianceFrameworkType,
  ExpectedPersonalData,
  PIICategory,
  PIIFieldDetection,
} from '@sandforge/shared';
import { orgClassificationLabel, wholeDigitsOf } from '@sandforge/shared';
import type { OrgFieldClassification } from '@sandforge/shared';
import type { PIIDetector, PIIField } from '../../core/precheck/PIIDetector.js';
import type {
  ObjectClassification,
  OrgClassificationRead,
} from '../../core/precheck/readOrgClassification.js';
import {
  unreadClassificationsOf,
  unreadGoesAsReadWords,
  type UnreadClassification,
} from '../../core/precheck/unreadClassification.js';
import { contactPointOf, isPersonNameField } from '../../core/precheck/PIIDetector.js';
import { hiddenClassifiedFields, holdsValue } from '../dataops/personalDataFields.js';
import {
  everythingKindOf,
  isOnlyACount,
  isPersonalNumber,
  fieldsBeside,
  NAMED_BY_A_RULE,
} from '../dataops/everyPersonalField.js';
import type { EveryPersonalFieldKind } from '../dataops/everyPersonalField.js';
import { suggestMaskingRule } from '../dataops/maskingSuggestion.js';
import { personalCheckboxesOf as checkboxesOf } from '../dataops/personalCheckboxes.js';
import { numberRoomOf } from '../forge/describeBounds.js';
import { hiddenClassifiedLine } from '../forge/forgeClassification.js';
import type { ObjectDescribeResult } from './SchemaScanner.js';
import { takesNoText } from './SmartAnonymizer.js';

/** The detector's classification, in the compliance engine's categories. */
const CATEGORY: Readonly<Record<PIIField['classification'], PIICategory>> = {
  PII: 'PII',
  PHI: 'PHI',
  PCI: 'PCI',
  Confidential: 'SENSITIVE',
};

/**
 * The method a detection suggests, for a framework whose rule leaves the
 * choice open: the one the framework rules name for its category elsewhere.
 */
const SUGGESTED: Readonly<Record<PIICategory, AnonymizationMethod>> = {
  PII: 'fake',
  PHI: 'nullify',
  PCI: 'mask',
  SENSITIVE: 'hash',
  NONE: 'fake',
};

/**
 * The detector's patterns for what authenticates a card: PCI-DSS keeps none of
 * it, masked or not, where a card number keeps its last four digits.
 */
const CARD_AUTHENTICATION: ReadonlySet<string> = new Set([
  'credit_card_security',
  'credit_card_expiry',
]);

/**
 * The method a detection suggests for a field of a type: a picked value, a
 * date and a number are emptied whatever their category suggests
 * (`takesNoText`), and so is what authenticates a card.
 */
function suggestedFor(category: PIICategory, type: string, pattern?: string): AnonymizationMethod {
  return takesNoText(type) || (pattern !== undefined && CARD_AUTHENTICATION.has(pattern))
    ? 'nullify'
    : SUGGESTED[category];
}

/** What a detection says of its field, from the describe. */
function fieldOf(
  objectApiName: ApiName,
  field: ObjectDescribeResult['fields'][number],
): Pick<
  PIIFieldDetection,
  | 'objectApiName'
  | 'fieldApiName'
  | 'fieldLabel'
  | 'fieldType'
  | 'fieldLength'
  | 'required'
  | 'unique'
> {
  return {
    objectApiName,
    fieldApiName: field.name,
    fieldLabel: field.label,
    fieldType: field.type,
    // A describe gives a number a length of 0.
    ...(field.length !== undefined && field.length > 0 ? { fieldLength: field.length } : {}),
    ...(field.nillable ? {} : { required: true as const }),
    ...(field.unique === true ? { unique: true as const } : {}),
  };
}

/**
 * What the mode `everything` says of a field that holds a person's number as a
 * number: how many digits the one made up in its place may have. Nothing of
 * any other, and nothing in the frameworks, which empty a number.
 */
function numberHeldBy(
  objectApiName: ApiName,
  field: ObjectDescribeResult['fields'][number],
  everything: boolean,
): Pick<PIIFieldDetection, 'personalNumber'> {
  if (!everything) return {};
  if (!isPersonalNumber(everythingKindOf(objectApiName, field, NAMED_BY_A_RULE))) return {};
  const digits = wholeDigitsOf(numberRoomOf(field));
  return { personalNumber: digits !== undefined && digits > 0 ? { digits } : {} };
}

/** How the detector found a field, in the profile's words. */
const METHOD: Readonly<Record<PIIField['detectionMethod'], PIIFieldDetection['detectionMethod']>> =
  {
    name_pattern: 'field_name',
    type_analysis: 'field_name',
    content_pattern: 'content_sampling',
  };

/** How sure a field the mode `everything` adds is: the user asked for every personal field. */
const EVERYTHING_CONFIDENCE = 1;

/**
 * The method an insert of the mode `everything` writes into a field it adds,
 * from the one rule the product chooses a personal field's method by
 * (`suggestMaskingRule`), in the methods Autopilot's anonymizer writes. A
 * postal code, which DataOps truncates, is emptied: the anonymizer keeps no
 * prefix of a value. A long text is redacted whole, `[REDACTED]`: the
 * anonymizer replaces no part of a text. A field no method fits, emptied.
 *
 * @param kind - What the mode adds the field for.
 * @param field - The field, as the scan described it: an insert sets it.
 */
export function everythingMethodOf(
  kind: EveryPersonalFieldKind,
  field: Pick<
    ObjectDescribeResult['fields'][number],
    'name' | 'label' | 'type' | 'nillable' | 'createable'
  >,
): AnonymizationMethod {
  const rule = suggestMaskingRule(
    {
      field: {
        name: field.name,
        label: field.label,
        type: field.type,
        nillable: field.nillable,
        updateable: field.createable,
      },
      classification: 'PII',
      detectedBy: 'name',
      pattern: kind,
      ...(isPersonalNumber(kind) ? { personalNumber: true as const } : {}),
    },
    true,
  );
  switch (rule?.ruleType) {
    case 'fake':
    case 'mask':
    case 'hash':
    case 'preserve_format':
    case 'redact':
    case 'nullify':
      return rule.ruleType;
    default:
      return field.nillable ? 'nullify' : 'mask';
  }
}

/** How sure a text field named for an email or a phone is: the detector's own figure for a phone type. */
const CONTACT_POINT_CONFIDENCE = 0.9;

/**
 * How sure a field the org classifies is: the org's own word, an admin's
 * choice in Setup.
 */
const ORG_CLASSIFICATION_CONFIDENCE = 1;

/**
 * The personal fields of every object of a plan that a copy writes, as the
 * detector names them from their API names, labels and types — and, as Forge
 * adds them, the text fields an API name gives to an email address or a phone
 * number, which no pattern finds in an API name — and, given how the org
 * classifies its fields, those an admin classified as personal in Setup
 * (`readOrgClassification`), each with the method its class suggests.
 *
 * Only fields an insert can set: a computed or stamped field is never sent,
 * and a rule on it anonymizes nothing.
 *
 * In the mode `everything` (the framework `every_personal_field`), it adds
 * every field the mode covers that the detector and the org leave
 * (`everythingKindOf`): company names, an assistant's name, every part of an
 * address, a birthdate under another name, a person's number held as a number
 * and the long texts, each with the
 * method the product gives such a field ({@link everythingMethodOf}). And the
 * checkboxes that say something of a person, unticked, but for those that say
 * what the person chose, an opt-out or a consent, which every mode copies. The plan says those it copies
 * ({@link copiedCheckboxesOf}).
 *
 * @param detector - The detector the session runs (`infraServices.piiDetector`).
 * @param describes - The plan's objects, as the scan described them.
 * @param classified - How the org classifies the fields of each object, when read.
 * @param everything - Whether the run anonymizes every personal field.
 */
export function detectPersonalFields(
  detector: Pick<PIIDetector, 'detectPII'>,
  describes: ReadonlyMap<ApiName, ObjectDescribeResult>,
  classified?: ReadonlyMap<string, ObjectClassification>,
  everything = false,
): PIIFieldDetection[] {
  const found: PIIFieldDetection[] = [];
  for (const [objectApiName, describe] of describes) {
    const written = describe.fields.filter((f) => f.createable && holdsValue(f));
    const byName = new Map(written.map((f) => [f.name, f]));
    const detected = new Map<string, PIIFieldDetection>();
    const result = detector.detectPII(
      objectApiName,
      written.map((f) => ({ apiName: f.name, label: f.label, type: f.type })),
    );
    for (const detection of result.piiFields) {
      const field = byName.get(detection.fieldApiName);
      if (!field) continue;
      // Named for what it counts, "Phone Count": the mode knows it from a phone.
      if (everything && isOnlyACount(detection.pattern, field)) continue;
      const category = CATEGORY[detection.classification];
      const number = numberHeldBy(objectApiName, field, everything);
      detected.set(field.name, {
        ...fieldOf(objectApiName, field),
        ...number,
        piiCategory: category,
        detectionMethod: METHOD[detection.detectionMethod],
        confidence: detection.confidence,
        suggestedMethod: number.personalNumber
          ? 'fake'
          : suggestedFor(category, field.type, detection.pattern),
      });
    }
    for (const field of written) {
      if (detected.has(field.name) || contactPointOf(field.name, field.type) === undefined) {
        continue;
      }
      detected.set(field.name, {
        ...fieldOf(objectApiName, field),
        piiCategory: 'PII',
        detectionMethod: 'field_name',
        confidence: CONTACT_POINT_CONFIDENCE,
        suggestedMethod: 'fake',
      });
    }
    const orgClassified = classified?.get(objectApiName)?.fields;
    for (const field of written) {
      const org = orgClassified?.get(field.name.toLowerCase());
      if (org === undefined || detected.has(field.name)) continue;
      const category = CATEGORY[org.classification.classification];
      const number = numberHeldBy(objectApiName, field, everything);
      detected.set(field.name, {
        ...fieldOf(objectApiName, field),
        ...number,
        piiCategory: category,
        detectionMethod: 'org_classification',
        confidence: ORG_CLASSIFICATION_CONFIDENCE,
        suggestedMethod: number.personalNumber ? 'fake' : suggestedFor(category, field.type),
      });
    }
    const beside = fieldsBeside(objectApiName, describe.fields);
    for (const field of everything ? written : []) {
      const kind = everythingKindOf(objectApiName, field, beside);
      if (kind === undefined || detected.has(field.name)) continue;
      detected.set(field.name, {
        ...fieldOf(objectApiName, field),
        ...numberHeldBy(objectApiName, field, everything),
        piiCategory: 'PII',
        detectionMethod: 'field_name',
        confidence: EVERYTHING_CONFIDENCE,
        suggestedMethod: everythingMethodOf(kind, field),
      });
    }
    found.push(...detected.values());
    if (everything) {
      found.push(
        ...personalCheckboxesOf(detector, objectApiName, describe, classified)
          .filter(({ optOut }) => !optOut)
          .map(({ found }) => found),
      );
    }
  }
  return found;
}

/**
 * The checkboxes of an object that say something of a person, those an insert
 * sets, by the rule every module reads (`personalCheckboxes`), those that say
 * what the person chose among them, and told apart (`optOut`): no run unticks
 * one, whoever says it is personal.
 */
function personalCheckboxesOf(
  detector: Pick<PIIDetector, 'detectPII'>,
  objectApiName: ApiName,
  describe: ObjectDescribeResult,
  classified?: ReadonlyMap<string, ObjectClassification>,
): Array<{ found: PIIFieldDetection; optOut: boolean }> {
  return checkboxesOf(
    objectApiName,
    describe.fields.filter((field) => field.createable),
    classified?.get(objectApiName)?.fields,
    detector,
  ).map(({ field, classification, detection, optOut }) => ({
    found: {
      ...fieldOf(objectApiName, field),
      piiCategory: CATEGORY[classification],
      detectionMethod: detection ? METHOD[detection.detectionMethod] : 'org_classification',
      confidence: detection?.confidence ?? ORG_CLASSIFICATION_CONFIDENCE,
      suggestedMethod: 'nullify',
    },
    optOut,
  }));
}

/** A checkbox a plan says it copies as the source holds it. */
type CopiedCheckbox = NonNullable<AnonymizationSummary['copiedCheckboxes']>[number];

/**
 * The checkboxes of a plan's objects that say something of a person and that
 * its run copies as they are: every one of them, or, in the mode
 * `everything`, which unticks the others, those alone that say what the
 * person chose, an opt-out or a consent.
 */
export function copiedCheckboxesOf(
  detector: Pick<PIIDetector, 'detectPII'>,
  describes: ReadonlyMap<ApiName, ObjectDescribeResult>,
  classified: ReadonlyMap<string, ObjectClassification> | undefined,
  everything: boolean,
): CopiedCheckbox[] {
  return [...describes]
    .flatMap(([objectApiName, describe]) =>
      personalCheckboxesOf(detector, objectApiName, describe, classified),
    )
    .filter(({ optOut }) => !everything || optOut)
    .map(({ found, optOut }) => ({
      objectApiName: found.objectApiName,
      fieldApiName: found.fieldApiName,
      ...(optOut ? { optOut: true as const } : {}),
    }));
}

/** The plan with the checkboxes that say something of a person and that it copies as they are. */
export function withCopiedCheckboxes<P extends { anonymizationSummary: AnonymizationSummary }>(
  plan: P,
  checkboxes: readonly CopiedCheckbox[],
): P {
  if (checkboxes.length === 0) return plan;
  return {
    ...plan,
    anonymizationSummary: { ...plan.anonymizationSummary, copiedCheckboxes: checkboxes },
  };
}

/**
 * The graph of a plan with, on each object, the personal fields found and the
 * rules its run anonymizes them by: what the panel marks an object with, and
 * counts. The scan builds the graph before a framework is chosen, so its
 * nodes hold neither.
 *
 * @param graph - The graph of the plan, which the run reads: left as it is.
 * @param detected - The personal fields of the plan.
 * @param rules - The rules the plan applies.
 */
export function withPersonalFields(
  graph: AutopilotGraph,
  detected: readonly PIIFieldDetection[],
  rules: readonly AutopilotAnonymizationRule[],
): AutopilotGraph {
  if (detected.length + rules.length === 0) return graph;
  return {
    ...graph,
    nodes: graph.nodes.map((node) => ({
      ...node,
      piiFields: detected.filter((d) => d.objectApiName === node.objectApiName),
      anonymizationRules: rules.filter((r) => r.objectApiName === node.objectApiName),
    })),
  };
}

/**
 * The detector's findings with an AI scan's added: a field both name keeps
 * the detector's finding, one only the scan names is added. A scan never
 * takes a field away.
 */
export function withAiDetections(
  detected: readonly PIIFieldDetection[],
  ai: readonly PIIFieldDetection[],
): PIIFieldDetection[] {
  const key = (d: PIIFieldDetection): string => `${d.objectApiName}.${d.fieldApiName}`;
  const known = new Set(detected.map(key));
  return [...detected, ...ai.filter((d) => !known.has(key(d)))];
}

/** The objects whose records are people a framework expects anonymized. */
const PERSON_OBJECTS: readonly ApiName[] = ['Contact', 'Lead'];

/**
 * The person objects of a plan on which a framework that anonymizes has no
 * rule for a name, an email or a phone. A contact's or a lead's carries all
 * three; a rule missing for one copies it in clear, and the plan says so.
 * `none` expects nothing.
 *
 * @param framework - The framework the plan runs under.
 * @param objects - The plan's objects.
 * @param rules - The rules the plan applies.
 */
export function personalDataNotCovered(
  framework: ComplianceFrameworkType,
  objects: Iterable<ApiName>,
  rules: readonly AutopilotAnonymizationRule[],
): NonNullable<AnonymizationSummary['notCovered']> {
  if (framework === 'none') return [];
  const planned = new Set(objects);
  const notCovered: NonNullable<AnonymizationSummary['notCovered']> = [];
  for (const objectApiName of PERSON_OBJECTS) {
    if (!planned.has(objectApiName)) continue;
    const covered = rules
      .filter((rule) => rule.objectApiName === objectApiName)
      .map((rule) => rule.fieldApiName);
    const missing: ExpectedPersonalData[] = [];
    if (!covered.some(isPersonNameField)) missing.push('name');
    if (!covered.some((f) => contactPointOf(f, 'string') === 'email')) missing.push('email');
    if (!covered.some((f) => contactPointOf(f, 'string') === 'phone')) missing.push('phone');
    if (missing.length > 0) notCovered.push({ objectApiName, missing });
  }
  return notCovered;
}

/**
 * The plan with the objects whose classification the org refused to read,
 * said beside what the classification added: their fields stand as the
 * detector names them.
 *
 * @param plan - The plan as generated.
 * @param read - The read of the classification, when it was made.
 */
export function withClassificationRefusals<
  P extends { anonymizationSummary: AnonymizationSummary },
>(
  plan: P,
  read: OrgClassificationRead | undefined,
  describes?: ReadonlyMap<ApiName, ObjectDescribeResult>,
): P {
  const refused = unreadClassificationsOf(read);
  const hidden = hiddenOf(read, describes).map(({ objectApiName, fieldApiName }) => ({
    objectApiName,
    fieldApiName,
  }));
  if (refused.length === 0 && hidden.length === 0) return plan;
  const summary = plan.anonymizationSummary;
  return {
    ...plan,
    anonymizationSummary: {
      ...summary,
      orgClassification: {
        fields: summary.orgClassification?.fields ?? 0,
        refused,
        ...(hidden.length > 0 ? { hidden } : {}),
      },
    },
  };
}

/**
 * The objects a plan writes records of whose classification the org did not
 * give: a field it alone names personal there goes as read, so the run waits
 * for them to be accepted by name.
 *
 * @param plan - What the plan says of the read ({@link withClassificationRefusals}).
 * @param writes - The records it writes, by object.
 */
export function classificationNotReadOf(
  plan: { anonymizationSummary: Pick<AnonymizationSummary, 'orgClassification'> },
  writes: { objects: ReadonlyArray<{ objectApiName: string; rows: number }> },
): UnreadClassification[] {
  const written = new Set(writes.objects.flatMap((o) => (o.rows > 0 ? [o.objectApiName] : [])));
  return (plan.anonymizationSummary.orgClassification?.refused ?? []).flatMap((o) =>
    written.has(o.objectApiName) ? [{ objectApiName: o.objectApiName, message: o.message }] : [],
  );
}

/**
 * A fitted plan with what the plan it came from said of the fields of its
 * objects: how the org's classification was read, and the checkboxes it
 * copies. A fit chooses records, and said neither.
 */
export function withWhatWasReadOf<P extends { anonymizationSummary: AnonymizationSummary }>(
  fitted: P,
  { anonymizationSummary: before }: { anonymizationSummary: AnonymizationSummary },
): P {
  if (before.orgClassification === undefined && before.copiedCheckboxes === undefined) {
    return fitted;
  }
  return {
    ...fitted,
    anonymizationSummary: {
      ...fitted.anonymizationSummary,
      ...(before.orgClassification ? { orgClassification: before.orgClassification } : {}),
      ...(before.copiedCheckboxes ? { copiedCheckboxes: before.copiedCheckboxes } : {}),
    },
  };
}

/**
 * The fields the org classifies that the describe of their object does not
 * show the user the source is read as: never read, so never copied.
 */
function hiddenOf(
  read: OrgClassificationRead | undefined,
  describes: ReadonlyMap<ApiName, ObjectDescribeResult> | undefined,
): Array<{ objectApiName: string; fieldApiName: string; classification: OrgFieldClassification }> {
  if (read === undefined || describes === undefined) return [];
  const hidden: Array<{
    objectApiName: string;
    fieldApiName: string;
    classification: OrgFieldClassification;
  }> = [];
  for (const [objectApiName, describe] of describes) {
    const object = read.objects.get(objectApiName);
    if (object === undefined || object.refused !== undefined) continue;
    for (const field of hiddenClassifiedFields(describe.fields, object.fields)) {
      hidden.push({
        objectApiName,
        fieldApiName: field.fieldApiName,
        classification: field.orgClassification,
      });
    }
  }
  return hidden;
}

/**
 * What the command line says of the read of the classification: the requests
 * it sent, the fields only the org's classification names, with their groups
 * and level, and each object whose read the org refused. Names only: no
 * value is read.
 */
export function classificationLines(
  read: OrgClassificationRead,
  detected: readonly PIIFieldDetection[],
  describes?: ReadonlyMap<ApiName, ObjectDescribeResult>,
): string[] {
  const added = detected.filter((d) => d.detectionMethod === 'org_classification');
  const lines = [
    `classification: ${added.length} field(s) only the source org's classification names, ` +
      `anonymized with the rest (${read.requests} Tooling request(s))`,
  ];
  for (const d of added) {
    const org = read.objects.get(d.objectApiName)?.fields.get(d.fieldApiName.toLowerCase());
    const label = org ? orgClassificationLabel(org.classification) : d.piiCategory;
    lines.push(`  ${d.objectApiName}.${d.fieldApiName}: ${label}`);
  }
  const unread = unreadClassificationsOf(read);
  if (unread.length > 0) lines.push(`  ${unreadGoesAsReadWords(unread)}`);
  for (const hidden of hiddenOf(read, describes)) lines.push(hiddenClassifiedLine(hidden));
  return lines;
}
