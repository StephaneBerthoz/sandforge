/**
 * What a masking run masks of the person accounts of Account.
 *
 * A person account is a person held as an account: its first and last names,
 * its email, its phones, its birthdate and its mailing address are fields of
 * the account — `FirstName`, `PersonEmail`, `PersonBirthdate`, the custom
 * fields of its contact as `__pc` — and the templates name none of them.
 * Run on the accounts of an org with person accounts, the GDPR template masked
 * the billing street and the phone of every account, and left every person's
 * name, email, phones, birthdate and mailing address in clear.
 *
 * So a template masks on a person account what it masks on a contact: each of
 * its Contact rules applies to the field of the account that holds, for a
 * person account, what the contact's field holds. The fields only a person
 * account holds that the personal data detector names, and that no rule
 * covers, are overwritten as an erasure overwrites them. Those rules apply to
 * person accounts only, never to a business account, which holds none of
 * them but its phone; and no rule writes on a row a field the kind of account
 * it is cannot hold (`leftOutForAccountKind`): a person account's name is the
 * platform's, computed from its first and last names, and refused from an
 * update.
 */

import type { AnonymizationTemplateRule, DataOpsAnonymizationRule } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  ACCOUNT,
  CONTACT,
  accountKindOf,
  isPersonAccountField,
  leftOutForAccountKind,
} from '../../core/common/platformRecords.js';
import type { PIIDetector } from '../../core/precheck/PIIDetector.js';
import type { DescribedField } from './DataQualityScanner.js';
import { isCustomAddressPart } from './everyPersonalField.js';
import {
  detectPersonalData,
  erasureMethodOf,
  type PersonalDataField,
} from './personalDataFields.js';

/** The flag of an account that tells a person account's row, read with the rows a run masks. */
export const PERSON_ACCOUNT_FLAG = 'IsPersonAccount';

/**
 * Whether an org has person accounts: its Account has `IsPersonAccount`. A
 * describe the org refuses is taken for none, as before this was asked, and
 * logged.
 */
export async function orgHasPersonAccounts(
  conn: {
    describe: (objectApiName: string) => Promise<{ fields: ReadonlyArray<{ name: string }> }>;
  },
  log: (line: string) => void,
): Promise<boolean> {
  try {
    return (await conn.describe(ACCOUNT)).fields.some((f) => f.name === PERSON_ACCOUNT_FLAG);
  } catch (err: unknown) {
    log(
      `[WARN] dataops: whether the org has person accounts was not read: ${extractErrorMessage(err)}`,
    );
    return false;
  }
}

/**
 * The rules a template derives for the person accounts of one object: its
 * Contact rules on the fields of Account a person account holds them in
 * ({@link personAccountRules}); none for any other object. They mask only
 * where the org has person accounts, on those only.
 */
export function personRulesOfObject(
  template: { rules: readonly AnonymizationTemplateRule[] },
  objectName: string,
): AnonymizationTemplateRule[] {
  return objectName.toLowerCase() === ACCOUNT.toLowerCase()
    ? personAccountRules(template.rules)
    : [];
}

/**
 * The fields of a contact a person account holds under the same name: the
 * parts of its name, and the phone and fax it shares with its account.
 */
const SAME_NAME_ON_THE_ACCOUNT: ReadonlySet<string> = new Set([
  'FirstName',
  'LastName',
  'MiddleName',
  'Suffix',
  'Salutation',
  'Phone',
  'Fax',
]);

/**
 * The field of an account that holds, for a person account, what `field`
 * holds on its contact: the same name for the parts of the name, the phone
 * and the fax; `Person` before the name for the contact's other standard
 * fields — `Email` is `PersonEmail`, `MailingStreet` is `PersonMailingStreet`;
 * `__pc` for a custom field, and `__ps` for a part of a custom address,
 * `Home__Street__s`. A field the account does not have is not in its
 * describe, and its rule masks nothing.
 *
 * @param field - A field of Contact, as a template names it.
 */
export function personAccountFieldOf(field: string): string | undefined {
  if (SAME_NAME_ON_THE_ACCOUNT.has(field)) return field;
  if (field.endsWith('__c')) return `${field.slice(0, -'__c'.length)}__pc`;
  if (field.endsWith('__s')) return `${field.slice(0, -'__s'.length)}__ps`;
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(field)) return undefined;
  return `Person${field}`;
}

/**
 * The other way round: the field of a contact that holds, for a person
 * account, what `field` holds on its account. Undefined for a field of the
 * account alone, as its industry.
 *
 * @param field - A field of Account.
 */
export function contactFieldHeldIn(field: string): string | undefined {
  const held = contactFieldOf(field);
  return personAccountFieldOf(held) === field ? held : undefined;
}

/**
 * The rules a template applies to the person accounts of Account: each of its
 * Contact rules, on the field of the account that holds what the contact's
 * does (`personAccountFieldOf`). A field the template names on Account itself
 * keeps the template's rule.
 *
 * @param rules - Every rule of the template.
 */
export function personAccountRules(
  rules: readonly AnonymizationTemplateRule[],
): AnonymizationTemplateRule[] {
  // An object whatever its case, as Salesforce reads it: a rule written
  // `contact.Email` derived nothing.
  const fieldOf = (rule: AnonymizationTemplateRule, object: string): string | undefined =>
    rule.fieldPattern.toLowerCase().startsWith(`${object.toLowerCase()}.`)
      ? rule.fieldPattern.slice(object.length + 1)
      : undefined;
  const named = new Set(
    rules.flatMap((rule) => {
      const field = fieldOf(rule, ACCOUNT);
      return field === undefined ? [] : [field.toLowerCase()];
    }),
  );
  const derived: AnonymizationTemplateRule[] = [];
  for (const rule of rules) {
    const contactField = fieldOf(rule, CONTACT);
    const field = contactField === undefined ? undefined : personAccountFieldOf(contactField);
    if (field === undefined || named.has(field.toLowerCase())) continue;
    named.add(field.toLowerCase());
    derived.push({ ...rule, fieldPattern: `${ACCOUNT}.${field}` });
  }
  return derived;
}

/** A field of the account as its describe gives it, as far as the masking reads it. */
export interface MaskableField {
  name: string;
  label?: string;
  type?: string;
  updateable?: boolean;
  nillable?: boolean;
  calculated?: boolean;
}

/** What a masking run applies to the person accounts of an object, beside the template's own rules. */
export interface PersonAccountMasking {
  /** The rules on fields of the person accounts, under the names the describe gives them. */
  rules: DataOpsAnonymizationRule[];
  /** The fields those rules mask: on a person account only, never on a business one. */
  personOnly: ReadonlySet<string>;
  /** The fields the derived rules name that the describe does not list (`personFieldsHidden`). */
  unseen: string[];
}

/**
 * What a run masks of the person accounts of an object, or nothing where it
 * has none: an object other than Account, or an org without person accounts,
 * whose account has no `IsPersonAccount`.
 *
 * The rules a template derives for them (`personAccountRules`), on the fields
 * the describe has and that no rule of the template's own already masks; then
 * the fields only a person account holds that the detector names from their
 * API names, labels and types, that an update can set and that no rule covers,
 * each overwritten as an erasure overwrites it (`erasureMethodOf`): a made-up
 * value where the anonymizer knows one of the kind, nothing where the field
 * may be empty.
 *
 * @param input.objectApiName - The object the run masks.
 * @param input.fields - Its describe's fields.
 * @param input.kept - The template's own rules the describe kept.
 * @param input.derived - The rules the template derives for person accounts.
 * @param input.detector - The personal data detector the session runs.
 */
export function personAccountMasking(input: {
  objectApiName: string;
  fields: readonly MaskableField[];
  kept: readonly DataOpsAnonymizationRule[];
  derived: readonly DataOpsAnonymizationRule[];
  detector: Pick<PIIDetector, 'detectPII'>;
}): PersonAccountMasking | undefined {
  if (input.objectApiName.toLowerCase() !== ACCOUNT.toLowerCase()) return undefined;
  if (!input.fields.some((f) => f.name === PERSON_ACCOUNT_FLAG)) return undefined;
  const byName = new Map(input.fields.map((f) => [f.name.toLowerCase(), f]));
  const taken = new Set(input.kept.map((rule) => rule.fieldApiName.toLowerCase()));
  const rules: DataOpsAnonymizationRule[] = [];
  const personOnly = new Set<string>();
  const unseen: string[] = [];
  const add = (rule: DataOpsAnonymizationRule, field: MaskableField): void => {
    taken.add(field.name.toLowerCase());
    personOnly.add(field.name);
    rules.push({ ...rule, objectApiName: ACCOUNT, fieldApiName: field.name });
  };
  for (const rule of input.derived) {
    const field = byName.get(rule.fieldApiName.toLowerCase());
    if (!field) {
      unseen.push(rule.fieldApiName);
      continue;
    }
    if (taken.has(field.name.toLowerCase())) continue;
    add(rule, field);
  }
  // Every field is put to the detector, those a rule has taken too: a name
  // beside it is what makes a NIF, or a `Nom__pc`, someone's.
  for (const { found, field } of detectedAsContact(input.detector, input.fields)) {
    if (taken.has(field.name.toLowerCase())) continue;
    add(
      {
        objectApiName: ACCOUNT,
        fieldApiName: field.name,
        method: erasureMethodOf({ ...found.field, name: field.name }),
        config: {},
      },
      field,
    );
  }
  return { rules, personOnly, unseen };
}

/**
 * The fields only a person account holds that the detector names and an
 * update can set. They are put to it under the contact's names, so it names on
 * a person account what it names on a contact: its patterns read
 * `MailingStreet`, and `PersonMailingStreet` runs the words together. A custom
 * address is left to the rules: the detector would take it for one by its
 * label alone.
 */
function detectedAsContact(
  detector: Pick<PIIDetector, 'detectPII'>,
  fields: readonly MaskableField[],
): Array<{ found: PersonalDataField; field: MaskableField }> {
  const asContact = new Map<string, MaskableField>();
  const described: DescribedField[] = fields
    .filter(
      (f) =>
        isPersonAccountField(f.name) &&
        !isCustomAddressPart(f.name) &&
        f.updateable === true &&
        f.calculated !== true,
    )
    .map((f) => {
      const name = contactFieldOf(f.name);
      asContact.set(name, f);
      return { ...f, name, label: f.label ?? f.name, type: f.type ?? 'string' };
    });
  return detectPersonalData(detector, CONTACT, described).flatMap((found) => {
    const field = asContact.get(found.field.name);
    return field ? [{ found, field }] : [];
  });
}

/**
 * The fields of a person account a masking overwrites whatever its template
 * says, by API name in lower case ({@link personAccountMasking}): what a
 * template is not said to leave.
 *
 * @param detector - The personal data detector.
 * @param fields - Account's described fields.
 */
export function detectedOnPersonAccounts(
  detector: Pick<PIIDetector, 'detectPII'>,
  fields: readonly MaskableField[],
): ReadonlySet<string> {
  return new Set(detectedAsContact(detector, fields).map(({ field }) => field.name.toLowerCase()));
}

/**
 * Which of the fields a template's derived rules name, and Account's describe
 * leaves out, the org hides from the user rather than lacks.
 *
 * A describe lists only what the user may read, and a person account's
 * fields are its contact's: field-level security that hides a contact's
 * Birthdate hides the PersonBirthdate of every person account. Left out
 * without a word, such a rule let `--object Account` mask the rest of the
 * person accounts, end in success, and leave every birthdate in clear. So a
 * field is hidden unless Contact's describe shows the field it stands for:
 * then the field is one the platform gives no person account — a contact's
 * Description is shown, and a person account has no PersonDescription — and
 * there is nothing to mask. An org that will not describe Contact shows none.
 *
 * @param unseen - The fields of the derived rules Account's describe lacks.
 * @param contactFields - Contact's describe's fields, or undefined when the
 *   org would not describe it.
 */
export function personFieldsHidden(
  unseen: readonly string[],
  contactFields: readonly { name: string }[] | undefined,
): string[] {
  const shown = new Set((contactFields ?? []).map((f) => f.name.toLowerCase()));
  return unseen.filter((field) => !shown.has(contactFieldOf(field).toLowerCase()));
}

/**
 * The field of a contact a field only a person account holds stands for: the
 * one `personAccountFieldOf` gives it from, `PersonEmail` for `Email`.
 */
function contactFieldOf(field: string): string {
  if (field.endsWith('__pc')) return `${field.slice(0, -'__pc'.length)}__c`;
  if (field.endsWith('__ps')) return `${field.slice(0, -'__ps'.length)}__s`;
  if (field.startsWith('Person') && !field.includes('__')) return field.slice('Person'.length);
  return field;
}

/**
 * The rules a row of `objectApiName` is masked by: on Account, without those
 * on a field the kind of account the row is cannot hold, and without those of
 * the person accounts on a business account; on any other object, all of them.
 *
 * @param row - The row as the run read it, `IsPersonAccount` included.
 * @param rules - Every rule the run applies to the object.
 * @param personOnly - The fields masked on person accounts only.
 */
export function rulesOfRow(
  objectApiName: string,
  row: Record<string, unknown>,
  rules: readonly DataOpsAnonymizationRule[],
  personOnly: ReadonlySet<string>,
): DataOpsAnonymizationRule[] {
  if (objectApiName.toLowerCase() !== ACCOUNT.toLowerCase()) return [...rules];
  const kind = accountKindOf(row, false);
  return rules.filter(
    (rule) =>
      !leftOutForAccountKind(ACCOUNT, rule.fieldApiName, kind) &&
      (kind === 'person' || !personOnly.has(rule.fieldApiName)),
  );
}
