/**
 * What `sandforge seed --object` fills the fields of an object with, read from
 * the target's describe of it.
 */
import type { SeedTemplate } from '@sandforge/shared';
import { describedFieldRule, integerDigitsOf } from '@sandforge/shared';
import { ACCOUNT, leftOutForAccountKind } from '../src/core/common/platformRecords.js';

/** A field of the target's describe, the part its rule is chosen from. */
export interface DescribedObjectField {
  name: string;
  type: string;
  createable: boolean;
  nillable: boolean;
  defaultedOnCreate?: boolean;
  length?: number;
  precision?: number;
  scale?: number;
  digits?: number;
  unique?: boolean;
  externalId?: boolean;
  picklistValues?: Array<{ value?: string | null; active?: boolean }>;
  referenceTo?: readonly string[] | null;
}

type SeedFieldRules = SeedTemplate['objects'][number]['fieldRules'];

/**
 * The fields to fill for an object, and what to fill them with.
 *
 * An object with no field rules writes nothing — the validator refuses it now
 * — so `--object Name:count` has to name some. They come from the target's own
 * describe, through the same `describedFieldRule` the panel gives a field it
 * has just described, so what this writes is what the panel would write for
 * the same object: a text cut to the field's length, a number within its
 * digits, a percentage within 100. Picking the method alone, as this did,
 * drew numbers up to 1000 for a two-digit field, which the org refuses.
 *
 * What the platform insists on, plus `Name` and the object's standard email
 * and phone fields: a seed is meant to make an org usable, not to fill every
 * column it has, and run into a client sandbox, contacts and accounts with
 * neither an email nor a phone were no use to test anything that reaches a
 * customer. The faker draws addresses under reserved domains and numbers from
 * the ranges kept for fiction (`LocaleData`), so nobody is reached. A lookup
 * is filled by a relation the command line names, never by a rule of its own.
 * The object decides whose name a name field holds, as in the panel: a
 * person's on a contact, a company's on an account. An account is written as a
 * business account, without the fields only a person account holds — unless
 * `--record-type` gave it a person account's record type: then it is written
 * as a person account, with a person's first and last names and the person's
 * email and phones (`PersonEmail`, `PersonMobilePhone`…), drawn as a contact's
 * are, and without `Name`, which the platform computes from the two names and
 * refuses from a write.
 *
 * @param accountKind - How an account is written: a business account unless a
 *   person account's record type was chosen (`accountKindOfRecordTypes`).
 */
export function rulesFromDescribe(
  fields: DescribedObjectField[],
  objectApiName?: string,
  accountKind: 'business' | 'person' = 'business',
): SeedFieldRules {
  const person = accountKind === 'person' && objectApiName === ACCOUNT;
  const wanted = fields.filter(
    (f) =>
      f.createable &&
      !leftOutForAccountKind(objectApiName ?? '', f.name, person ? 'person' : 'business') &&
      (f.name === 'Name' ||
        isContactPoint(f) ||
        (person && PERSON_NAME_PARTS.has(f.name)) ||
        (!f.nillable && f.defaultedOnCreate !== true)),
  );
  return wanted.flatMap((field) => ruleOf(field, objectApiName));
}

/** The rule a field starts with, as the panel gives it; none when nothing fills it. */
function ruleOf(field: DescribedObjectField, objectApiName: string | undefined): SeedFieldRules {
  const picklistValues = (field.picklistValues ?? [])
    .filter((p) => p.active !== false && typeof p.value === 'string')
    .map((p) => p.value as string);
  // A subject is picked among the values the org suggests, or typed.
  const typed = picklistValues.length > 0 ? 'picklist' : 'string';
  const rule = describedFieldRule({
    fieldApiName: field.name,
    type: field.type === 'combobox' ? typed : field.type,
    picklistValues,
    referenceTo: [],
    length: field.length ?? 0,
    integerDigits: integerDigitsOf(field),
    unique: field.unique === true,
    objectApiName,
  });
  // Nothing to fill it with: the platform answers for the field.
  if (rule.ruleType === 'static' && rule.config.staticValue === undefined) return [];
  return [
    {
      fieldApiName: field.name,
      fieldType: field.type,
      ruleType: rule.ruleType,
      config: rule.config,
    },
  ];
}

/**
 * What an activity is known by, though the org requires none of it. An event's
 * end follows from its start and its length.
 */
const KNOWN_BY: ReadonlyMap<string, readonly string[]> = new Map([
  ['Task', ['Subject', 'ActivityDate']],
  ['Event', ['Subject', 'StartDateTime', 'DurationInMinutes']],
]);

/** The types an optional field is drawn of; no lookup, address, file or encrypted text. */
const DRAWN_TYPES: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'picklist',
  'combobox',
  'date',
  'datetime',
  'int',
  'double',
  'currency',
  'percent',
]);

/** The most optional fields filled for an object that requires none. */
const MOST_OPTIONAL_FIELDS = 5;

/**
 * The rules of an object the org requires no field of, which
 * {@link rulesFromDescribe} finds nothing to fill of and a run with no field
 * refuses: a task, or a custom object numbered by the org. An activity gets
 * the fields it is known by; any other object the first optional fields a seed
 * can draw, in the order the org gives them. A field the org gives a value of
 * its own is left to it, as a task's status, which its automation may watch,
 * and so is one it holds unique or an external id; a checkbox of the org's own
 * is drawn, one of the platform's turns a feature on and is not. None for an
 * object the org requires a lookup of, whose records would all be refused.
 */
export function optionalRules(
  fields: DescribedObjectField[],
  objectApiName: string,
): SeedFieldRules {
  const drawn = (field: DescribedObjectField): SeedFieldRules => {
    if (!field.createable || field.unique === true || field.externalId === true) return [];
    if (field.type === 'boolean' && field.name.endsWith('__c')) {
      return [
        {
          fieldApiName: field.name,
          fieldType: field.type,
          ruleType: 'faker',
          config: { fakerMethod: 'boolean' },
        },
      ];
    }
    if (!DRAWN_TYPES.has(field.type) || field.defaultedOnCreate === true) return [];
    return ruleOf(field, objectApiName);
  };
  if (requiredLookups(fields).length > 0) return [];
  const known = (KNOWN_BY.get(objectApiName) ?? []).flatMap((name) =>
    fields.filter((field) => field.name === name).flatMap(drawn),
  );
  return known.length > 0 ? known : fields.flatMap(drawn).slice(0, MOST_OPTIONAL_FIELDS);
}

/** The lookups the org refuses a record without: a relation fills one, no rule of its own does. */
function requiredLookups(fields: DescribedObjectField[]): DescribedObjectField[] {
  return fields.filter(
    (field) =>
      field.type === 'reference' &&
      field.createable &&
      !field.nillable &&
      field.defaultedOnCreate !== true,
  );
}

/** Why an object nothing fills cannot be seeded by its name alone, and what can. */
export function nothingToFill(fields: DescribedObjectField[], objectApiName: string): string {
  const [lookup, ...others] = requiredLookups(fields);
  if (lookup) {
    const parent = lookup.referenceTo?.[0] ?? '<Parent>';
    return (
      `--object ${objectApiName}: the org requires ${[lookup, ...others].map((f) => f.name).join(' and ')}, ` +
      `which a seed fills from the records of another object. Add --relation ${objectApiName}.` +
      `${lookup.name}=${parent}, with --existing to take them from the org` +
      (others.length > 0
        ? '; a relation fills one lookup, so give the others in a template file, with ' +
          '--template-file.'
        : '.')
    );
  }
  return (
    `--object ${objectApiName}: the org requires none of its fields, and none is one a seed ` +
    'draws by itself: there is nothing to write. Name its fields and their values in a ' +
    'template file and give it with --template-file, or place its records under others with ' +
    `--relation ${objectApiName}.<Lookup>=<Parent>.`
  );
}

/**
 * A standard email or phone field — `Email`, `Phone`, `MobilePhone`, `Fax` —
 * which a seed fills with a value nobody holds. A custom one is the org's
 * own, which a validation rule or a duplicate rule may watch: left to a rule.
 */
function isContactPoint(field: { name: string; type: string }): boolean {
  return (field.type === 'email' || field.type === 'phone') && !field.name.includes('__');
}

/**
 * The name parts a person account is written with, which its describe lets
 * be empty — a business account holds none — and the platform builds `Name`
 * from: without a last name the account is refused.
 */
const PERSON_NAME_PARTS: ReadonlySet<string> = new Set(['FirstName', 'LastName']);
