/**
 * What each name of a record that is someone takes of the person made up for
 * it, on an object an admin added whose own fields say it is a person
 * (`isPersonObject`): its `Name` a first and a last name, and the fields that
 * hold one of the two, that one. A clone wrote a company's name in the first
 * and a token in the others, `fake_1a2b3c4d`, three people for one record.
 *
 * Pure: names and types in, parts out.
 */

import { namePartOf } from '../autopilot/namedPersonFields.js';
import { fieldNamesOf } from './fieldNamesOf.js';
import { isOtherFirstNameField } from './firstNameFields.js';
import {
  isPersonObject,
  namesOfThePerson,
  wholeNamesOfThePerson,
  type PersonObjectField,
} from './personObjects.js';

/** What a field takes of a person made up: one of their names, or the two together. */
export type PersonNamePart = 'firstName' | 'lastName' | 'wholeName';

const PARTS: Readonly<Partial<Record<string, PersonNamePart>>> = {
  first: 'firstName',
  last: 'lastName',
  whole: 'wholeName',
};

const NOBODY: ReadonlyMap<string, PersonNamePart> = new Map();

/**
 * The part each field of an object takes, by API name; none where its records
 * are not people. A middle name is made up as on any object, and so is a name
 * of someone else, `Spouse_First_Name__c`.
 *
 * @param objectApiName - The object.
 * @param fields - Its fields, or those the run anonymizes of it.
 */
export function personNamePartsOf(
  objectApiName: string,
  fields: readonly PersonObjectField[],
): ReadonlyMap<string, PersonNamePart> {
  if (!isPersonObject(objectApiName, fields)) return NOBODY;
  const parts = new Map<string, PersonNamePart>([['Name', 'wholeName']]);
  for (const name of wholeNamesOfThePerson(objectApiName, fields)) parts.set(name, 'wholeName');
  for (const name of namesOfThePerson(objectApiName, fields)) {
    const part = PARTS[namePartOf(objectApiName, name, 'string') ?? ''];
    if (part !== undefined) parts.set(name, part);
  }
  return parts;
}

/** A rule on a field of an object, with what its field is of where the run read it. */
interface RuleOnAField {
  objectApiName: string;
  fieldApiName: string;
  takes?: { type?: string };
  namePart?: PersonNamePart;
}

/**
 * What each of the fields a run anonymizes takes of a person's name, of all
 * its objects: those of one say together whether its records are people.
 */
export function namePartsOfEach(
  fields: Iterable<PersonObjectField & { objectApiName: string }>,
): (objectApiName: string, fieldApiName: string) => PersonNamePart | undefined {
  const byObject = new Map<string, PersonObjectField[]>();
  for (const { objectApiName, ...field } of fields) {
    const its = byObject.get(objectApiName);
    if (its) its.push(field);
    else byObject.set(objectApiName, [field]);
  }
  const parts = new Map(
    [...byObject].map(([objectApiName, its]) => [
      objectApiName,
      personNamePartsOf(objectApiName, its),
    ]),
  );
  return (objectApiName, fieldApiName) => parts.get(objectApiName)?.get(fieldApiName);
}

/**
 * The rules of a masking that anonymizes everything, each told the part of a
 * person's name its field takes: a rule stands on each field the run took for
 * one of theirs.
 */
export function withNameParts<R extends RuleOnAField>(rules: readonly R[]): R[] {
  const partOf = namePartsOfEach(
    rules.map(({ objectApiName, fieldApiName, takes }) => ({
      objectApiName,
      name: fieldApiName,
      type: takes?.type,
    })),
  );
  return rules.map((rule) => {
    const namePart = partOf(rule.objectApiName, rule.fieldApiName);
    return namePart === undefined ? rule : { ...rule, namePart };
  });
}

/** The first and the last name each record that is someone holds in fields of their own. */
export type HalvesOfRow = (record: Readonly<Record<string, unknown>>) => {
  first?: string;
  last?: string;
};

/**
 * What reads the two halves on each record of an object: which fields hold
 * them is looked for once for all its records, when the first is asked.
 */
export function halvesOfEach(
  objectApiName: string,
  records: Iterable<Readonly<Record<string, unknown>>>,
): HalvesOfRow {
  let fields: { first?: string; last?: string } | undefined;
  return (record) => {
    fields ??= halvesHeldBy(
      personNamePartsOf(
        objectApiName,
        fieldNamesOf(records).map((name) => ({ name })),
      ),
    );
    const held = (field: string | undefined): string | undefined => {
      const value = field === undefined ? undefined : record[field];
      return typeof value === 'string' && value.trim() !== '' ? value : undefined;
    };
    return { first: held(fields.first), last: held(fields.last) };
  };
}

/**
 * The one field that holds the person's first name, and the one that holds
 * their last name: what says which words of their whole name are which. None
 * where two may.
 */
export function halvesHeldBy(parts: ReadonlyMap<string, PersonNamePart>): {
  first?: string;
  last?: string;
} {
  const only = (of: PersonNamePart): string | undefined => {
    const names = [...parts].filter(([name, part]) => part === of && !isOtherFirstNameField(name));
    return names.length === 1 ? names[0]?.[0] : undefined;
  };
  const first = only('firstName');
  const last = only('lastName');
  return { ...(first ? { first } : {}), ...(last ? { last } : {}) };
}
