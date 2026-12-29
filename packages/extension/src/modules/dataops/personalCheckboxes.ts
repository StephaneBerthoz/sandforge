import type { OrgFieldClassification } from '@sandforge/shared';

import {
  PERSONAL_ATTRIBUTE_PATTERNS,
  PIIDetector,
  type PIIField,
  saysAnOptOut,
} from '../../core/precheck/PIIDetector.js';

/**
 * Which checkboxes of an object say something of a person, and which of them
 * a run may untick: the one rule Forge, Sync, DataOps, Frozen Dataset, the
 * replay of a backup and Autopilot read, so that none of them copies a
 * declared disability another unticks.
 *
 * A checkbox says something of a person when the detector names it by its API
 * name, when its label names what someone is (`PERSONAL_ATTRIBUTE_PATTERNS`),
 * or when an admin classified it as personal in Setup. A check made of an
 * email or a passport, whose label alone names one, is none.
 *
 * An opt-out is named with the others and never unticked: the copy would say
 * the person agreed to be reached (`saysAnOptOut`).
 *
 * Pure: it reads the describe of one object, and neither the org nor a record.
 */

/** What the rule reads of a field; a describe kept without labels has its name alone. */
export interface CheckboxCandidate {
  name: string;
  type: string;
  label?: string;
}

/** A checkbox that says something of a person. */
export interface PersonalCheckbox<F extends CheckboxCandidate> {
  field: F;
  classification: PIIField['classification'];
  /** What the detector says of it; absent when the org's classification alone names it. */
  detection?: PIIField;
  /** It says what the person refused: no run unticks it. */
  optOut: boolean;
}

/** Whether a field is a checkbox, by the type a describe gives it. */
export function isCheckbox(field: Pick<CheckboxCandidate, 'type'>): boolean {
  return field.type.toLowerCase() === 'boolean';
}

/** Built once: its patterns are the same for every object. */
let ownDetector: PIIDetector | undefined;

/**
 * The checkboxes of an object that say something of a person, in the order of
 * the describe, each with whether it is an opt-out.
 *
 * @param objectApiName - The object.
 * @param fields - Its described fields; those of another type are passed over.
 * @param classified - The fields the org classifies as personal, by API name in
 *   lower case; none when it was not read.
 * @param detector - The detector the session runs; one of its own by default.
 */
export function personalCheckboxesOf<F extends CheckboxCandidate>(
  objectApiName: string,
  fields: readonly F[],
  classified?: ReadonlyMap<
    string,
    { classification: Pick<OrgFieldClassification, 'classification'> }
  >,
  detector: Pick<PIIDetector, 'detectPII'> = (ownDetector ??= new PIIDetector()),
): PersonalCheckbox<F>[] {
  const checkboxes = fields.filter(isCheckbox);
  if (checkboxes.length === 0) return [];
  const detected = (labelOf: (field: F) => string): PIIField[] =>
    detector.detectPII(
      objectApiName,
      checkboxes.map((f) => ({ apiName: f.name, label: labelOf(f), type: f.type })),
    ).piiFields;
  const byApiName = new Set(detected((f) => f.name).map((d) => d.fieldApiName));
  const named = new Map(
    detected((f) => f.label ?? f.name)
      .filter(
        (d) => byApiName.has(d.fieldApiName) || PERSONAL_ATTRIBUTE_PATTERNS.has(d.pattern ?? ''),
      )
      .map((d) => [d.fieldApiName, d]),
  );
  return checkboxes.flatMap((field): PersonalCheckbox<F>[] => {
    const detection = named.get(field.name);
    const classification =
      detection?.classification ??
      classified?.get(field.name.toLowerCase())?.classification.classification;
    if (classification === undefined) return [];
    return [
      {
        field,
        classification,
        ...(detection ? { detection } : {}),
        optOut: saysAnOptOut(field.name, field.label ?? field.name),
      },
    ];
  });
}

/**
 * What the detector says of a checkbox the mode `everything` unticks by its
 * describe alone, or `undefined` for any other field: an opt-out, a mere
 * check, one the org's classification alone names.
 */
export function untickedCheckbox(field: CheckboxCandidate): PIIField | undefined {
  if (!isCheckbox(field)) return undefined;
  const [checkbox] = personalCheckboxesOf('unknown', [field]);
  return checkbox?.optOut === false ? checkbox.detection : undefined;
}
