/**
 * What `sandforge seed --object` fills the fields of an object with, read from
 * the target's describe of it.
 */
import type { SeedTemplate } from '@sandforge/shared';
import { describedFieldRule, integerDigitsOf } from '@sandforge/shared';
import { ACCOUNT, leftOutForAccountKind } from '../src/core/common/platformRecords.js';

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
  fields: Array<{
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
    picklistValues?: Array<{ value?: string | null; active?: boolean }>;
  }>,
  objectApiName?: string,
  accountKind: 'business' | 'person' = 'business',
): SeedTemplate['objects'][number]['fieldRules'] {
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
  const rules: SeedTemplate['objects'][number]['fieldRules'] = [];
  for (const field of wanted) {
    const rule = describedFieldRule({
      fieldApiName: field.name,
      type: field.type,
      picklistValues: (field.picklistValues ?? [])
        .filter((p) => p.active !== false && typeof p.value === 'string')
        .map((p) => p.value as string),
      referenceTo: [],
      length: field.length ?? 0,
      integerDigits: integerDigitsOf(field),
      unique: field.unique === true,
      objectApiName,
    });
    // Nothing to fill it with: the platform answers for the field.
    if (rule.ruleType === 'static' && rule.config.staticValue === undefined) continue;
    rules.push({
      fieldApiName: field.name,
      fieldType: field.type,
      ruleType: rule.ruleType,
      config: rule.config,
    });
  }
  return rules;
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
