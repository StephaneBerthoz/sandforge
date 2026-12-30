import { describe, it, expect } from 'vitest';
import type { DataOpsAnonymizationRule } from '@sandforge/shared';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { ANONYMIZATION_TEMPLATES } from '../../bridge/templates/anonymizationTemplates.js';
import {
  contactFieldHeldIn,
  detectedOnPersonAccounts,
  orgHasPersonAccounts,
  personAccountFieldOf,
  personAccountMasking,
  personAccountRules,
  personFieldsHidden,
  personRulesOfObject,
  rulesOfRow,
  type MaskableField,
} from './personAccountMasking.js';

/** A template that ships, by id. */
function shipped(id: string) {
  const template = ANONYMIZATION_TEMPLATES.find((t) => t.id === id);
  if (!template) throw new Error(`no template ${id}`);
  return template;
}

/** A rule as the masking engine takes it. */
function rule(fieldApiName: string, method: DataOpsAnonymizationRule['method'] = 'fake') {
  return { objectApiName: 'Account', fieldApiName, method, config: {} };
}

/**
 * The account of an org with person accounts, cut down to what a masking run
 * reads, with the labels the platform gives its fields.
 */
const PERSON_ACCOUNT_ORG: MaskableField[] = [
  { name: 'Id', label: 'Account ID', type: 'id', updateable: false },
  { name: 'IsPersonAccount', label: 'Is Person Account', type: 'boolean', updateable: false },
  { name: 'Name', label: 'Account Name', type: 'string', updateable: true, nillable: false },
  { name: 'Phone', label: 'Account Phone', type: 'phone', updateable: true, nillable: true },
  { name: 'Fax', label: 'Account Fax', type: 'phone', updateable: true, nillable: true },
  {
    name: 'BillingStreet',
    label: 'Billing Street',
    type: 'textarea',
    updateable: true,
    nillable: true,
  },
  { name: 'FirstName', label: 'First Name', type: 'string', updateable: true, nillable: true },
  { name: 'LastName', label: 'Last Name', type: 'string', updateable: true, nillable: true },
  { name: 'Salutation', label: 'Salutation', type: 'picklist', updateable: true, nillable: true },
  { name: 'PersonEmail', label: 'Email', type: 'email', updateable: true, nillable: true },
  { name: 'PersonMobilePhone', label: 'Mobile', type: 'phone', updateable: true, nillable: true },
  {
    name: 'PersonHomePhone',
    label: 'Home Phone',
    type: 'phone',
    updateable: true,
    nillable: true,
  },
  { name: 'PersonBirthdate', label: 'Birthdate', type: 'date', updateable: true, nillable: true },
  {
    name: 'PersonMailingStreet',
    label: 'Mailing Street',
    type: 'textarea',
    updateable: true,
    nillable: true,
  },
  {
    name: 'PersonMailingCity',
    label: 'Mailing City',
    type: 'string',
    updateable: true,
    nillable: true,
  },
  {
    name: 'PersonMailingPostalCode',
    label: 'Mailing Zip/Postal Code',
    type: 'string',
    updateable: true,
    nillable: true,
  },
  {
    name: 'PersonContactId',
    label: 'Person Contact ID',
    type: 'reference',
    updateable: false,
    nillable: true,
  },
];

describe('personAccountFieldOf', () => {
  it.each([
    ['FirstName', 'FirstName'],
    ['LastName', 'LastName'],
    ['Phone', 'Phone'],
    ['Email', 'PersonEmail'],
    ['MobilePhone', 'PersonMobilePhone'],
    ['MailingPostalCode', 'PersonMailingPostalCode'],
    ['Birthdate', 'PersonBirthdate'],
    ['Loyalty_Tier__c', 'Loyalty_Tier__pc'],
    ['Home__Street__s', 'Home__Street__ps'],
    ['ns__Site__Latitude__s', 'ns__Site__Latitude__ps'],
  ])("finds a contact's %s on a person account as %s", (contactField, accountField) => {
    expect(personAccountFieldOf(contactField)).toBe(accountField);
  });

  it('finds nothing for a wildcard', () => {
    expect(personAccountFieldOf('*')).toBeUndefined();
  });
});

describe('contactFieldHeldIn', () => {
  it.each([
    ['PersonEmail', 'Email'],
    ['LastName', 'LastName'],
    ['Fax', 'Fax'],
    ['Loyalty_Tier__pc', 'Loyalty_Tier__c'],
    ['Home__StateCode__ps', 'Home__StateCode__s'],
  ])("finds an account's %s on a person's contact as %s", (accountField, contactField) => {
    expect(contactFieldHeldIn(accountField)).toBe(contactField);
  });

  it.each(['Industry', 'Name', 'Loyalty_Tier__c', 'Site__Street__s'])(
    'finds nothing for %s, a field of the account alone',
    (accountField) => {
      expect(contactFieldHeldIn(accountField)).toBeUndefined();
    },
  );
});

describe('personAccountRules', () => {
  it("applies the GDPR template's contact rules to the fields of a person account, with their settings", () => {
    const derived = personAccountRules(shipped('tpl-gdpr-standard').rules);

    expect(derived.map((r) => r.fieldPattern)).toEqual([
      'Account.FirstName',
      'Account.LastName',
      'Account.PersonEmail',
      'Account.PersonMailingStreet',
      'Account.PersonMailingCity',
      'Account.PersonMailingPostalCode',
    ]);
    // The phone the template masks on every account keeps the account's rule.
    expect(derived.some((r) => r.fieldPattern === 'Account.Phone')).toBe(false);
    expect(derived[2]).toMatchObject({ ruleType: 'fake' });
  });

  it("carries a contact rule's settings to the person account's field", () => {
    const derived = personAccountRules(shipped('tpl-hipaa-health').rules);

    expect(derived.find((r) => r.fieldPattern === 'Account.PersonMailingPostalCode')).toEqual({
      fieldPattern: 'Account.PersonMailingPostalCode',
      ruleType: 'truncate',
      description: 'Truncate to first 3 digits.',
      config: { truncateLength: 3, truncateKeep: 'first' },
    });
    expect(derived.find((r) => r.fieldPattern === 'Account.PersonBirthdate')).toMatchObject({
      ruleType: 'nullify',
    });
  });

  it('reads the object of a rule whatever its case, as Salesforce reads it', () => {
    expect(
      personAccountRules([
        { fieldPattern: 'contact.Email', ruleType: 'hash', description: '' },
        { fieldPattern: 'CONTACT.Phone', ruleType: 'mask', description: '' },
        { fieldPattern: 'account.phone', ruleType: 'nullify', description: '' },
      ]).map((r) => r.fieldPattern),
    ).toEqual(['Account.PersonEmail']);
  });

  it("applies a rule on a part of a contact's own address to the same part on its person account", () => {
    expect(
      personAccountRules([
        { fieldPattern: 'Contact.Home__Street__s', ruleType: 'fake', description: '' },
        { fieldPattern: 'Contact.Home__StateCode__s', ruleType: 'nullify', description: '' },
      ]).map((r) => [r.fieldPattern, r.ruleType]),
    ).toEqual([
      ['Account.Home__Street__ps', 'fake'],
      ['Account.Home__StateCode__ps', 'nullify'],
    ]);
  });

  it('derives nothing from a template without contact rules', () => {
    expect(
      personAccountRules([
        { fieldPattern: 'Lead.Email', ruleType: 'hash', description: '' },
        { fieldPattern: 'Account.Name', ruleType: 'fake', description: '' },
      ]),
    ).toEqual([]);
  });
});

describe('personAccountMasking', () => {
  const detector = new PIIDetector();

  it('masks nothing apart on an object other than Account, or in an org without person accounts', () => {
    const derived = [rule('PersonEmail')];
    expect(
      personAccountMasking({
        objectApiName: 'Contact',
        fields: PERSON_ACCOUNT_ORG,
        kept: [],
        derived,
        detector,
      }),
    ).toBeUndefined();
    expect(
      personAccountMasking({
        objectApiName: 'Account',
        fields: PERSON_ACCOUNT_ORG.filter((f) => f.name !== 'IsPersonAccount'),
        kept: [],
        derived,
        detector,
      }),
    ).toBeUndefined();
  });

  it('keeps the derived rules on the fields the account has, and adds the person fields the detector names that no rule covers', () => {
    const masking = personAccountMasking({
      objectApiName: 'Account',
      fields: PERSON_ACCOUNT_ORG,
      kept: [rule('BillingStreet'), rule('Phone', 'mask')],
      derived: [rule('FirstName'), rule('LastName'), rule('PersonEmail'), rule('PersonNowhere')],
      detector,
    });

    const byField = new Map(masking?.rules.map((r) => [r.fieldApiName, r.method]));
    expect(byField.get('FirstName')).toBe('fake');
    expect(byField.get('PersonEmail')).toBe('fake');
    // A field the describe leaves out is not masked, and is told apart.
    expect(byField.has('PersonNowhere')).toBe(false);
    expect(masking?.unseen).toEqual(['PersonNowhere']);
    // What the template did not name, the detector does: a person's phones,
    // birthdate and salutation, overwritten as an erasure overwrites them.
    expect(byField.get('PersonMobilePhone')).toBe('fake');
    expect(byField.get('PersonHomePhone')).toBe('fake');
    expect(byField.get('PersonBirthdate')).toBe('nullify');
    expect(byField.get('Salutation')).toBe('nullify');
    // The account's own fields keep the template's rules, and a field no
    // update sets is not masked.
    expect(byField.has('Phone')).toBe(false);
    expect(byField.has('Fax')).toBe(false);
    expect(byField.has('PersonContactId')).toBe(false);
    expect([...(masking?.personOnly ?? [])]).toEqual(masking?.rules.map((r) => r.fieldApiName));
  });

  describe('on a field only the one beside it tells', () => {
    const text = (name: string): MaskableField => ({
      ...{ name, label: name.replace(/__pc$/, ''), type: 'string' },
      ...{ updateable: true, nillable: true },
    });
    const maskedBy = (rules: Parameters<typeof personAccountRules>[0], fields: MaskableField[]) =>
      personAccountMasking({
        objectApiName: 'Account',
        fields,
        kept: [],
        derived: personAccountRules(rules).map(({ fieldPattern, ruleType }) =>
          rule(
            fieldPattern.replace('Account.', ''),
            ruleType as DataOpsAnonymizationRule['method'],
          ),
        ),
        detector,
      })!.rules.map((r) => r.fieldApiName);

    it.each([
      'tpl-gdpr-standard',
      'tpl-ccpa-california',
      'tpl-hipaa-health',
      'tpl-sandbox-scrub',
      'tpl-gdpr-complete',
    ])('masks the tax number beside a name %s has a rule for', (id) => {
      const fields = [...PERSON_ACCOUNT_ORG, text('NIF__pc')];
      const masked = maskedBy(shipped(id).rules, fields);
      expect(masked).toContain('NIF__pc');
      // What the run masks is what the read of the fields a template leaves passes over.
      for (const field of detectedOnPersonAccounts(detector, fields)) {
        expect(masked.map((name) => name.toLowerCase())).toContain(field);
      }
    });

    it('masks the last name beside a first name a rule names, and each once', () => {
      const fields = [...PERSON_ACCOUNT_ORG, text('Prenom__pc'), text('Nom__pc')];
      const masked = maskedBy(
        [
          { fieldPattern: 'Contact.LastName', ruleType: 'fake', description: '' },
          { fieldPattern: 'Contact.Prenom__c', ruleType: 'fake', description: '' },
        ],
        fields,
      );
      expect(masked).toContain('Nom__pc');
      expect(new Set(masked).size).toBe(masked.length);
    });

    it('leaves the same two where nothing beside them says whose they are', () => {
      const fields = PERSON_ACCOUNT_ORG.filter(({ name }) => !/^(?:First|Last)Name$/.test(name));
      const masked = maskedBy([], [...fields, text('NIF__pc'), text('Nom__pc')]);
      expect(masked).not.toContain('NIF__pc');
      expect(masked).not.toContain('Nom__pc');
    });
  });

  it("leaves to the rules the address of a contact's own, which the detector names by its label alone", () => {
    const street: MaskableField = {
      name: 'Home_Address__Street__ps',
      label: 'Home Address (Street)',
      type: 'textarea',
      updateable: true,
      nillable: true,
    };
    const run = (derived: DataOpsAnonymizationRule[]) =>
      personAccountMasking({
        objectApiName: 'Account',
        fields: [...PERSON_ACCOUNT_ORG, street],
        kept: [],
        derived,
        detector,
      });

    expect(run([])?.rules.map((r) => r.fieldApiName)).not.toContain(street.name);
    expect(run([rule(street.name)])?.rules.map((r) => r.fieldApiName)).toContain(street.name);
    expect(run([rule(street.name)])?.personOnly.has(street.name)).toBe(true);
  });
});

describe('personFieldsHidden', () => {
  it("takes a person account's field the describe leaves out for hidden when the contact's is not shown either", () => {
    // Field-level security on a contact's Birthdate hides PersonBirthdate.
    expect(
      personFieldsHidden(
        ['PersonBirthdate', 'Loyalty_Tier__pc', 'FirstName'],
        [{ name: 'Id' }, { name: 'Email' }],
      ),
    ).toEqual(['PersonBirthdate', 'Loyalty_Tier__pc', 'FirstName']);
  });

  it('takes it for one the platform gives no person account when the contact shows its field', () => {
    expect(
      personFieldsHidden(['PersonDescription', 'PersonBirthdate'], [{ name: 'description' }]),
    ).toEqual(['PersonBirthdate']);
  });

  it('takes every one for hidden in an org that would not describe Contact', () => {
    expect(personFieldsHidden(['PersonEmail'], undefined)).toEqual(['PersonEmail']);
  });
});

describe('rulesOfRow', () => {
  const rules = [rule('Name'), rule('Phone', 'mask'), rule('FirstName'), rule('PersonEmail')];
  const personOnly = new Set(['FirstName', 'PersonEmail', 'Phone']);

  it("masks a business account by the account's own rules alone", () => {
    expect(
      rulesOfRow('Account', { Id: 'acc', IsPersonAccount: false }, rules, personOnly).map(
        (r) => r.fieldApiName,
      ),
    ).toEqual(['Name']);
  });

  it("masks no business account by a rule on its contact's own address, which the org refuses there", () => {
    const home = [rule('BillingStreet'), rule('Home__Street__ps')];
    const masked = (IsPersonAccount: boolean) =>
      rulesOfRow('Account', { Id: 'acc', IsPersonAccount }, home, new Set()).map(
        (r) => r.fieldApiName,
      );

    expect(masked(false)).toEqual(['BillingStreet']);
    expect(masked(true)).toEqual(['BillingStreet', 'Home__Street__ps']);
  });

  it('masks a person account by every rule but the name the platform computes', () => {
    expect(
      rulesOfRow('Account', { Id: 'acc', IsPersonAccount: true }, rules, personOnly).map(
        (r) => r.fieldApiName,
      ),
    ).toEqual(['Phone', 'FirstName', 'PersonEmail']);
  });

  it('masks a row of any other object by every rule', () => {
    expect(rulesOfRow('Contact', { Id: 'con' }, rules, personOnly)).toEqual(rules);
  });
});

describe('the person accounts of an org', () => {
  const org = (names: string[]) => ({
    describe: async (name: string) => {
      expect(name).toBe('Account');
      return { fields: names.map((field) => ({ name: field })) };
    },
  });

  it('are told by the flag of its accounts, and taken for none where it refuses to say', async () => {
    const said: string[] = [];
    const log = (line: string): void => void said.push(line);

    expect(await orgHasPersonAccounts(org(['Id', 'IsPersonAccount']), log)).toBe(true);
    expect(await orgHasPersonAccounts(org(['Id', 'Name']), log)).toBe(false);
    expect(said).toEqual([]);

    const refusing = { describe: () => Promise.reject(new Error('INVALID_TYPE: Account')) };
    expect(await orgHasPersonAccounts(refusing, log)).toBe(false);
    expect(said).toEqual([
      '[WARN] dataops: whether the org has person accounts was not read: INVALID_TYPE: Account',
    ]);
  });

  it('take rules on Account alone, whatever its case', () => {
    const template = {
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'mask' as const, config: {}, description: '' },
      ],
    };

    expect(personRulesOfObject(template, 'account').map((r) => r.fieldPattern)).toEqual([
      'Account.PersonEmail',
    ]);
    expect(personRulesOfObject(template, 'Contact')).toEqual([]);
  });
});
