/**
 * What a replay that masks does to each field of an object it writes: the
 * rule Forge's clone follows since 1.86, read on the other org's describe.
 *
 * - The fields the detector names by their API name and type are masked, each
 *   with the method of its category, a birthdate and a gender picked in a list
 *   emptied among them.
 * - So are the fields the org's classification designates as personal
 *   (`replayClassification.ts`), a date, a picklist or a number among them:
 *   a field an admin put in GDPR is about someone whatever its type. A field
 *   classified PCI takes the method of financial data.
 * - In the mode `everything`, the fields it adds are masked too: company
 *   names, an assistant's name, every part of an address, a birthdate under
 *   another name, a checkbox that says something of a person
 *   (`everythingKindOf`), one the org classifies among them; never one that
 *   says what the person chose, an opt-out or a consent (`personalCheckboxes`).
 *   Each text of one line none of them names is read as a clone reads it
 *   (`shortTextsOf`), what proves to be personal data in it replaced; an
 *   External ID or a field the org holds unique is written as read, a key the
 *   next write may find records by, and read for what it holds, to be named.
 * - The free text neither names is redacted where it stands: the email
 *   addresses, phone numbers and identifiers it holds, and the values the
 *   record's masked fields held, replaced; the rest of the text kept. It was
 *   written as read, and named.
 *
 * A field the other org holds unique is masked by a pseudonym of its own per
 * value (`DistinctPseudonyms`), never by one value for every record, which the
 * org refused on the second; the detector is told it is a key, and the keys it
 * sets aside are masked all the same (`personalFieldsWithKeys`).
 *
 * A field the other org does not let an insert set is never masked: the
 * replay does not write it. Pure: no org, no value read.
 */

import type { NumberRoom, OrgFieldClassification, RunAnonymizationMode } from '@sandforge/shared';
import { type PIIDetector, personalFieldsByApiName } from '../../../core/precheck/PIIDetector.js';
import {
  everythingFieldNames,
  everythingKindOf,
  shortTextsOf,
  NAMED_BY_A_RULE,
} from '../../dataops/everyPersonalField.js';
import { personalCheckboxesOf } from '../../dataops/personalCheckboxes.js';
import { holdsValue } from '../../dataops/personalDataFields.js';
import { personNamePartsOf } from '../../dataops/personNameParts.js';
import { numberRoomOf } from '../../forge/describeBounds.js';
import type { PIIFieldInfo } from '../../forge/ForgeAnonymizer.js';
import { personalFieldsWithKeys } from '../../forge/uniquePersonalFields.js';

/**
 * The types the detector is not asked about: an id, whose record is masked
 * itself, a checkbox, which the mode `everything` alone unticks
 * (`personalCheckboxes.ts`), and a time, which no method replaces. A date, a
 * list and a number it names are masked as a clone's are: a `Birthdate` and a
 * `Gender__c` were written as the checkpoint held them.
 */
const NOT_DETECTED_TYPES: ReadonlySet<string> = new Set(['id', 'reference', 'boolean', 'time']);

/** A field of the other org's describe, with the digits it takes where it holds numbers. */
export interface ReplayMaskedField extends NumberRoom {
  name: string;
  type: string;
  createable: boolean;
  updateable?: boolean;
  /** The most characters the field takes, when the describe says. */
  length?: number;
  /** Whether the other org holds the field's values unique, as its describe says. */
  unique?: boolean;
  /** Whether the other org marks the field an External ID. */
  externalId?: boolean;
  /** Whether the other org takes the field empty, as its describe says. */
  nillable?: boolean;
  /** The compound the field is a part of, which tells the part of an address. */
  compoundFieldName?: string;
  /** A checkbox's label, which may say something of a person where its name does not. */
  label?: string;
}

/** What a replay masks of one object. */
export interface ReplayMasking {
  /** The fields masked, as the anonymizer takes them. */
  fields: PIIFieldInfo[];
  /** Of `fields`, those the org's classification names. */
  classified: string[];
  /**
   * The free text redacted where it stands: in the mode `standard`, beside
   * `fields`, as the anonymizer's `redact`; in the mode `everything`, among
   * them, which the mode redacts itself.
   */
  redacted: string[];
  /**
   * In the mode `everything`, the checkboxes that say what the person chose,
   * an opt-out, a refusal or a consent: replayed as the checkpoint holds
   * them, and named, while the others are unticked.
   */
  optOuts: string[];
  /**
   * In the mode `everything`, that the object's own fields say its records
   * are people: its `Name`, among `fields`, is replaced as one's.
   */
  ofPeople: boolean;
  /** In the mode `everything`, the texts of one line read for the personal data they hold. */
  texts: ReplayText[];
  /** In the mode `everything`, those that are keys of the other org: read too, and written as read. */
  keys: ReplayText[];
}

/** A text of one line a replay reads, as the anonymizer takes it. */
export type ReplayText = Pick<PIIFieldInfo, 'name' | 'type' | 'length'>;

/**
 * What a replay masks of an object: see the module's comment.
 *
 * All the fields of the object say what it is one of: a tenant whose birthdate
 * no record holds is a person all the same, and its `Name` a name.
 *
 * @param objectApiName - The object.
 * @param fields - The other org's fields of the object, each of them.
 * @param classified - The fields the org's classification designates as
 *   personal, by API name in lower case; empty when it was not read.
 * @param mode - The mode the replay masks in.
 * @param detector - The personal data detector.
 * @param held - The fields the records replayed hold, the only ones masked and
 *   named; absent, every one.
 */
export function replayMaskingOf(
  objectApiName: string,
  fields: readonly ReplayMaskedField[],
  classified: ReadonlyMap<string, OrgFieldClassification>,
  mode: RunAnonymizationMode,
  detector: PIIDetector,
  held?: ReadonlySet<string>,
): ReplayMasking {
  const plan = maskingOfAll(objectApiName, fields, classified, mode, detector);
  if (held === undefined) return plan;
  const isHeld = (name: string): boolean => held.has(name);
  return {
    fields: plan.fields.filter(({ name }) => isHeld(name)),
    classified: plan.classified.filter(isHeld),
    redacted: plan.redacted.filter(isHeld),
    optOuts: plan.optOuts.filter(isHeld),
    ofPeople: plan.ofPeople && isHeld('Name'),
    texts: plan.texts.filter(({ name }) => isHeld(name)),
    keys: plan.keys.filter(({ name }) => isHeld(name)),
  };
}

/** What a replay masks of the fields of an object, whether its records hold them or not. */
function maskingOfAll(
  objectApiName: string,
  fields: readonly ReplayMaskedField[],
  classified: ReadonlyMap<string, OrgFieldClassification>,
  mode: RunAnonymizationMode,
  detector: PIIDetector,
): ReplayMasking {
  const written = fields.filter((field) => field.createable);
  const detected = new Set(
    personalFieldsWithKeys(
      (fields) => personalFieldsByApiName(detector, fields),
      written
        .filter((field) => !NOT_DETECTED_TYPES.has(field.type.toLowerCase()))
        .map((field) => ({
          name: field.name,
          type: field.type,
          ...(field.unique === true ? { unique: true } : {}),
        })),
    ),
  );
  // The checkboxes the mode `everything` unticks, but for what the person
  // chose; `standard` leaves each as it is.
  const checkboxes =
    mode === 'everything'
      ? personalCheckboxesOf(
          objectApiName,
          written,
          new Map([...classified].map(([name, classification]) => [name, { classification }])),
          detector,
        )
      : [];
  const unticked = new Set(
    checkboxes.filter((checkbox) => !checkbox.optOut).map((checkbox) => checkbox.field.name),
  );
  const byClassification = new Set(
    written
      .filter(
        (field) =>
          (holdsValue(field) || unticked.has(field.name)) &&
          classified.has(field.name.toLowerCase()),
      )
      .map((field) => field.name),
  );
  const named = written
    .filter((field) => detected.has(field.name) || byClassification.has(field.name))
    .map((field) => field.name);
  const added = new Set(
    mode === 'everything' ? everythingFieldNames(objectApiName, written, named) : [],
  );
  const masked = written.filter(
    (field) =>
      detected.has(field.name) ||
      byClassification.has(field.name) ||
      added.has(field.name) ||
      unticked.has(field.name),
  );
  const maskedNames = new Set(masked.map((field) => field.name));
  const redacted =
    mode === 'everything'
      ? masked.filter(
          (field) => everythingKindOf(objectApiName, field, NAMED_BY_A_RULE) === 'free_text',
        )
      : written.filter(
          (field) => field.type.toLowerCase() === 'textarea' && !maskedNames.has(field.name),
        );
  const texts =
    mode === 'everything'
      ? shortTextsOf(
          objectApiName,
          written.map((field) => ({ ...field, unique: false, externalId: false })),
          [...maskedNames],
        ).map(({ name }) => written.find((field) => field.name === name)!)
      : [];
  const isKey = (field: ReplayMaskedField): boolean =>
    field.unique === true || field.externalId === true;
  const textOf = ({ name, type, length }: ReplayMaskedField): ReplayText => ({
    name,
    type,
    ...(length !== undefined ? { length } : {}),
  });
  const parts = mode === 'everything' ? personNamePartsOf(objectApiName, written) : undefined;
  return {
    texts: texts.filter((field) => !isKey(field)).map(textOf),
    keys: texts.filter(isKey).map(textOf),
    fields: masked.map((field) => {
      const org = classified.get(field.name.toLowerCase());
      const namePart = parts?.get(field.name);
      return {
        name: field.name,
        type: field.type,
        ...(namePart !== undefined ? { namePart } : {}),
        ...(field.length !== undefined ? { length: field.length } : {}),
        ...(byClassification.has(field.name) && org !== undefined
          ? { classification: org.classification }
          : {}),
        ...(field.unique === true ? { unique: true } : {}),
        ...(field.nillable === false ? { required: true as const } : {}),
        ...(field.compoundFieldName ? { compoundFieldName: field.compoundFieldName } : {}),
        ...numberRoomOf(field),
      };
    }),
    classified: masked.filter((field) => byClassification.has(field.name)).map((f) => f.name),
    redacted: redacted.map((field) => field.name),
    optOuts: checkboxes.filter((c) => c.optOut).map((c) => c.field.name),
    ofPeople: maskedNames.has('Name') && parts?.has('Name') === true,
  };
}
