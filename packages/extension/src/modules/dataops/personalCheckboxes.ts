import type { OrgFieldClassification } from '@sandforge/shared';

import {
  PERSONAL_ATTRIBUTE_PATTERNS,
  PIIDetector,
  type PIIField,
} from '../../core/precheck/PIIDetector.js';
import { saysAnOptOut, speaksOfAChoice } from '../../core/precheck/personChoices.js';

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
 * What the person chose is named with the others and never unticked: an
 * opt-out or another refusal, which unticked would say they agreed
 * (`saysAnOptOut`); and, where nothing but the org's classification names the
 * checkbox, one that speaks of a consent, a refusal or an objection at all
 * (`speaksOfAChoice`).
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
  /** It says what the person chose, a refusal or a consent: no run unticks it. */
  optOut: boolean;
}

/** Whether a field is a checkbox, by the type a describe gives it. */
export function isCheckbox(field: Pick<CheckboxCandidate, 'type'>): boolean {
  return field.type.toLowerCase() === 'boolean';
}

/**
 * The checkboxes a run left because they say what a person chose, as its line
 * names them, or nothing when it left none: a run that cleared the others
 * says which it did not.
 *
 * @param fields - Each as `Object.Field`.
 */
export function choicesLeftLine(fields: readonly string[]): string[] {
  if (fields.length === 0) return [];
  return [
    `left as ${fields.length === 1 ? 'it is' : 'they are'}: ${fields.join(', ')}, which ` +
      `${fields.length === 1 ? 'says' : 'say'} what the person chose (an opt-out, a refusal or a ` +
      'consent): unticked, the record would say they chose otherwise',
  ];
}

/** Someone's name, which a checkbox is read beside where its object holds one. */
const A_NAME: CheckboxCandidate = { name: 'LastName', type: 'string' };

/** Built once: its patterns are the same for every object. */
let ownDetector: PIIDetector | undefined;

/**
 * The checkboxes of an object that say something of a person, in the order of
 * the describe, each with whether it says what the person chose.
 *
 * @param objectApiName - The object.
 * @param fields - Its described fields: those of another type are read for
 *   what they say of the checkboxes, and none is returned.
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
  // With the fields beside them: "Behinderung" is someone's beside their name,
  // and what holds up a building site elsewhere.
  const detected = (labelOf: (field: F) => string): PIIField[] =>
    detector.detectPII(
      objectApiName,
      fields.map((f) => ({ apiName: f.name, label: labelOf(f), type: f.type })),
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
        // Named by what it says someone is, `Health_Consent__c` is unticked as
        // before; named by the org alone, it is left as the person answered.
        optOut: (detection ? saysAnOptOut : speaksOfAChoice)(field.name, field.label ?? field.name),
      },
    ];
  });
}

/**
 * What the detector says of a checkbox the mode `everything` unticks by its
 * describe alone, or `undefined` for any other field: an opt-out, a mere
 * check, one the org's classification alone names.
 *
 * @param field - The field.
 * @param besideSomeone - Whether its object holds someone's name.
 */
export function untickedCheckbox(
  field: CheckboxCandidate,
  besideSomeone: boolean,
): PIIField | undefined {
  if (!isCheckbox(field)) return undefined;
  const [checkbox] = personalCheckboxesOf('unknown', besideSomeone ? [field, A_NAME] : [field]);
  return checkbox?.optOut === false ? checkbox.detection : undefined;
}
