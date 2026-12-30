import { describe, expect, it } from 'vitest';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import {
  approvalReadingOf,
  draftRules,
  rulesReviewOf,
  withDraftRules,
  withKeepApproved,
  type DraftObject,
} from './rulesDraft.js';
import { parsePseudonymRules, RulesFileError, type RuleSchemaField } from './rulesFile.js';
import {
  COMPUTED_NUMBERS,
  IDENTITY_NUMBERS,
  LOOK_ALIKES,
  PHONE_NUMBERS,
} from '../../test/numberFields.js';

const detector = new PIIDetector();

/** A field as the source's describe gives it, createable and nillable unless said. */
function field(name: string, type: string, extra: Partial<RuleSchemaField> = {}): RuleSchemaField {
  return { name, type, label: name, createable: true, nillable: true, ...extra };
}

const contact: DraftObject = {
  objectApiName: 'Contact',
  fields: [
    field('Id', 'id', { createable: false }),
    field('AccountId', 'reference', { referenceTo: ['Account'] }),
    field('FirstName', 'string', { compoundFieldName: 'Name' }),
    field('LastName', 'string', { compoundFieldName: 'Name', nillable: false }),
    field('Email', 'email'),
    field('MailingStreet', 'textarea', { compoundFieldName: 'MailingAddress' }),
    field('MailingPostalCode', 'string', { compoundFieldName: 'MailingAddress' }),
    field('Birthdate', 'date', { label: 'Birthdate' }),
    field('Description', 'textarea'),
    field('HasOptedOutOfEmail', 'boolean', { nillable: false, defaultedOnCreate: true }),
    field('LeadSource', 'picklist'),
    field('Loyalty_Code__c', 'string', { label: 'Loyalty code' }),
    field('CreatedDate', 'datetime', { createable: false }),
    field('Notes_Internal__c', 'textarea', { label: 'Notes' }),
  ],
  // An admin put a field with a neutral name in GDPR.
  classified: new Map([['loyalty_code__c', { name: 'Loyalty_Code__c' }]]),
};

const opportunity: DraftObject = {
  objectApiName: 'Opportunity',
  fields: [
    field('Name', 'string', { nillable: false }),
    field('Amount', 'currency'),
    field('CloseDate', 'date', { nillable: false }),
    field('Probability', 'percent'),
    field('StageName', 'picklist', { nillable: false }),
    field('Website__c', 'url'),
    field('CurrencyIsoCode', 'picklist', { restrictedPicklist: true }),
  ],
  classified: new Map(),
};

const account: DraftObject = {
  objectApiName: 'Account',
  fields: [
    field('Name', 'string', { nillable: false }),
    field('Industry', 'picklist', { restrictedPicklist: true }),
    field('BillingLatitude', 'double', { compoundFieldName: 'BillingAddress' }),
  ],
  classified: new Map(),
};

describe('draftRules', () => {
  const draft = draftRules([contact, opportunity, account], detector);
  const rule = (key: string) => draft.rules.get(key);

  it('gives a personal field the generator of what it holds, and says why it is personal', () => {
    expect(rule('Contact.Email')).toEqual({ generator: 'email', basis: 'detector' });
    expect(rule('Contact.FirstName')).toEqual({ generator: 'firstName', basis: 'detector' });
    expect(rule('Contact.LastName')).toEqual({ generator: 'lastName', basis: 'detector' });
    expect(rule('Contact.Birthdate')).toEqual({ generator: 'dateMonthStart', basis: 'detector' });
    expect(rule('Contact.MailingPostalCode')).toEqual({
      generator: 'postalCodeGeneralize',
      basis: 'address',
    });
    expect(rule('Contact.MailingStreet')).toEqual({ generator: 'clear', basis: 'address' });
    expect(rule('Account.BillingLatitude')).toEqual({ generator: 'geoRound1', basis: 'address' });
    // Neither its name nor its label says it: the org's classification does.
    expect(rule('Contact.Loyalty_Code__c')).toEqual({
      generator: 'clear',
      basis: 'classification',
    });
    expect([...draft.personal].sort()).toEqual([
      'Account.BillingLatitude',
      'Contact.Birthdate',
      'Contact.Email',
      'Contact.FirstName',
      'Contact.LastName',
      'Contact.Loyalty_Code__c',
      'Contact.MailingPostalCode',
      'Contact.MailingStreet',
    ]);
  });

  it("draws a name for a person's name beside a contact point's, and a number for a number", () => {
    const named = draftRules(
      [
        {
          objectApiName: 'Contact',
          fields: [
            field('Phone_First_Name__c', 'string'),
            field('Email_Last_Name__c', 'string'),
            field('Home_Phone__c', 'string'),
            // The type says it first.
            field('Mobile_Last_Name__c', 'phone'),
            field('Work_Surname__c', 'email'),
          ],
          classified: new Map(),
        },
      ],
      detector,
    ).rules;
    expect(
      [
        'Phone_First_Name__c',
        'Email_Last_Name__c',
        'Home_Phone__c',
        'Mobile_Last_Name__c',
        'Work_Surname__c',
      ].map((name) => named.get(`Contact.${name}`)?.generator),
    ).toEqual(['firstName', 'lastName', 'phoneE164', 'phoneE164', 'email']);
  });

  it('draws for a text named in Spanish, Portuguese, German, Italian or Dutch what it draws for one in English', () => {
    const generators = {
      Telefono__c: 'phoneE164',
      Handynummer__c: 'phoneE164',
      Correo__c: 'email',
      Nombre__c: 'firstName',
      Apellido__c: 'lastName',
      Cognome__c: 'lastName',
    };
    const fields = [...Object.keys(generators), 'DNI__c', 'Codice_Fiscale__c', 'Handy_Tip__c'];
    const named = draftRules(
      [
        {
          objectApiName: 'Contact',
          fields: fields.map((name) => field(name, 'string')),
          classified: new Map(),
        },
      ],
      detector,
    );
    for (const [name, generator] of Object.entries(generators)) {
      expect(named.rules.get(`Contact.${name}`)?.generator, name).toBe(generator);
    }
    expect([...named.personal]).toEqual(
      expect.arrayContaining(['Contact.DNI__c', 'Contact.Codice_Fiscale__c']),
    );
    expect([...named.personal]).not.toContain('Contact.Handy_Tip__c');
  });

  it("takes a person's number held as a number for personal, and proposes keeping what only looks like it", () => {
    // Labelled as Setup labels a new field, which the detector reads too.
    const fields = [...PHONE_NUMBERS, ...IDENTITY_NUMBERS, ...LOOK_ALIKES, ...COMPUTED_NUMBERS].map(
      ({ value: _value, name, ...held }) => ({
        ...held,
        name,
        label: name.replace(/__c$/, '').replace(/_/g, ' '),
      }),
    );
    const numbers = draftRules(
      [{ objectApiName: 'Contact', fields, classified: new Map() }],
      detector,
    );
    const ruled = (names: ReadonlyArray<{ name: string }>) =>
      names.map(({ name }) => numbers.rules.get(`Contact.${name}`));

    for (const rule of ruled(PHONE_NUMBERS)) {
      expect(rule).toEqual({ generator: 'phoneE164', basis: 'detector' });
    }
    for (const rule of ruled(IDENTITY_NUMBERS)) {
      expect(rule).toEqual({ generator: 'clear', basis: 'detector' });
    }
    for (const rule of ruled(LOOK_ALIKES)) {
      expect(rule).toEqual({ generator: 'clear', proposed: 'keep', basis: 'value' });
    }
    expect(ruled(COMPUTED_NUMBERS)).toEqual(COMPUTED_NUMBERS.map(() => undefined));
    // Kept by a file someone approved before: said personal when it is drafted again.
    const kept = {
      rulesVersion: '1.0.0',
      rules: { 'Contact.Mobile__c': { generator: 'keep', approved: true, basis: 'value' } },
    };
    expect(withDraftRules(kept, numbers).keptButPersonal).toEqual(['Contact.Mobile__c']);
  });

  it("draws an address for the copy of an email's sender, a picklist to its describe, as for the sender", () => {
    const listed = { restrictedPicklist: true, picklistValues: ['desk@acme.example'] };
    const email = draftRules(
      [
        {
          objectApiName: 'EmailMessage',
          fields: [
            field('FromAddress', 'email'),
            field('ValidatedFromAddress', 'picklist', listed),
            field('Source', 'picklist', { ...listed, picklistValues: ['Case'] }),
          ],
          classified: new Map(),
        },
      ],
      detector,
    ).rules;

    expect(email.get('EmailMessage.ValidatedFromAddress')).toEqual(
      email.get('EmailMessage.FromAddress'),
    );
    expect(email.get('EmailMessage.ValidatedFromAddress')?.generator).toBe('email');
    expect(email.has('EmailMessage.Source')).toBe(false);
  });

  it('redacts free text, names a company by a made-up one, and proposes keeping values for someone to approve', () => {
    expect(rule('Contact.Description')).toEqual({ generator: 'redact', basis: 'text' });
    expect(rule('Opportunity.Name')).toEqual({ generator: 'redact', basis: 'text' });
    expect(rule('Account.Name')).toEqual({ generator: 'companyName', basis: 'company' });
    for (const key of [
      'Contact.HasOptedOutOfEmail',
      'Contact.LeadSource',
      'Opportunity.Amount',
      'Opportunity.CloseDate',
      'Opportunity.Probability',
    ]) {
      expect(rule(key), key).toEqual({ generator: 'clear', proposed: 'keep', basis: 'value' });
    }
    expect(rule('Opportunity.Website__c')).toEqual({ generator: 'clear', basis: 'other' });
  });

  it('clears a checkbox that says something of a person, by its name, its label or the org, and proposes keeping an opt-out and a mere check', () => {
    const box = (name: string, label = name) => field(name, 'boolean', { label, nillable: false });
    const boxes = draftRules(
      [
        {
          objectApiName: 'Contact',
          fields: [
            box('Has_Disability__c'),
            box('Flag_3__c', 'Union membership'),
            box('Flag_9__c'),
            box('HasOptedOutOfEmail', 'Email Opt Out'),
            box('Religion_Opt_Out__c'),
            box('Survey_Opt_Out__c'),
            box('Marketing_Consent__c'),
            box('Passport_Verified__c', 'Passport Verified'),
          ],
          classified: new Map(
            ['Flag_9__c', 'Survey_Opt_Out__c', 'Marketing_Consent__c'].map((name) => [
              name.toLowerCase(),
              { name },
            ]),
          ),
        },
      ],
      detector,
    );
    const said = (name: string) => boxes.rules.get(`Contact.${name}`);
    expect(said('Has_Disability__c')).toEqual({ generator: 'clear', basis: 'detector' });
    expect(said('Flag_3__c')).toEqual({ generator: 'clear', basis: 'detector' });
    expect(said('Flag_9__c')).toEqual({ generator: 'clear', basis: 'classification' });
    for (const kept of [
      'HasOptedOutOfEmail',
      'Religion_Opt_Out__c',
      'Survey_Opt_Out__c',
      'Marketing_Consent__c',
      'Passport_Verified__c',
    ]) {
      expect(said(kept), kept).toEqual({ generator: 'clear', proposed: 'keep', basis: 'value' });
    }
    expect([...boxes.personal].sort()).toEqual([
      'Contact.Flag_3__c',
      'Contact.Flag_9__c',
      'Contact.Has_Disability__c',
    ]);
  });

  it("writes no rule for what a load links, cannot write, or keeps by default as the schema's own words", () => {
    for (const key of [
      'Contact.Id',
      'Contact.AccountId',
      'Contact.CreatedDate',
      'Opportunity.StageName',
      'Opportunity.CurrencyIsoCode',
      'Account.Industry',
    ]) {
      expect(draft.rules.has(key), key).toBe(false);
    }
  });

  it("takes for personal what the whole product does by a field's name: a person's or a company's name, a custom address part, a birthdate", () => {
    // Neither the detector nor a compound address names them, and the org
    // classifies none: redacted, a text that names nothing it recognizes went
    // into the dataset as the source held it, an assistant's name, a street,
    // a city; a birthdate under another name was proposed for keeping.
    const named = draftRules(
      [
        {
          objectApiName: 'Contact',
          fields: [
            field('AssistantName', 'string', { label: "Assistant's Name" }),
            field('Suffix', 'string'),
            field('Spouse_Name__c', 'string', { label: 'Spouse' }),
            field('Street__c', 'string', { label: 'Street' }),
            field('Ville__c', 'string', { label: 'Ville' }),
            field('Adresse__c', 'textarea', { label: 'Adresse' }),
            field('Zip__c', 'string', { label: 'Zip' }),
            field('Code_Postal__c', 'string', { label: 'Code postal' }),
            field('Strasse__c', 'string', { label: 'Strasse' }),
            field('PLZ__c', 'string', { label: 'PLZ' }),
            field('Ort__c', 'string', { label: 'Ort' }),
            field('Ort_der_Messe__c', 'string', { label: 'Ort der Messe' }),
            field('Date_Naissance__c', 'date', { label: 'Date de naissance' }),
            field('Department', 'string'),
          ],
          classified: new Map(),
        },
        {
          objectApiName: 'Account',
          fields: [
            field('PersonAssistantName', 'string', { label: 'Assistant' }),
            field('Tradestyle', 'string'),
            field('TickerSymbol', 'string', { label: 'Ticker Symbol' }),
            field('Website', 'url'),
          ],
          classified: new Map(),
        },
        {
          objectApiName: 'Case',
          fields: [field('SuppliedCompany', 'string', { label: 'Company' })],
          classified: new Map(),
        },
      ],
      detector,
    );
    const ruleOf = (key: string) => named.rules.get(key);

    expect(ruleOf('Contact.AssistantName')).toEqual({ generator: 'lastName', basis: 'detector' });
    expect(ruleOf('Contact.Suffix')).toEqual({ generator: 'lastName', basis: 'detector' });
    expect(ruleOf('Contact.Spouse_Name__c')).toEqual({ generator: 'lastName', basis: 'detector' });
    expect(ruleOf('Account.PersonAssistantName')).toEqual({
      generator: 'lastName',
      basis: 'detector',
    });
    expect(ruleOf('Contact.Street__c')).toEqual({ generator: 'clear', basis: 'address' });
    expect(ruleOf('Contact.Ville__c')).toEqual({ generator: 'clear', basis: 'address' });
    expect(ruleOf('Contact.Adresse__c')).toEqual({ generator: 'clear', basis: 'address' });
    expect(ruleOf('Contact.Strasse__c')).toEqual({ generator: 'clear', basis: 'address' });
    expect(ruleOf('Contact.Ort__c')).toEqual({ generator: 'clear', basis: 'address' });
    expect(ruleOf('Contact.Ort_der_Messe__c')).toEqual({ generator: 'redact', basis: 'text' });
    for (const key of ['Contact.Zip__c', 'Contact.Code_Postal__c', 'Contact.PLZ__c']) {
      expect(ruleOf(key), key).toEqual({ generator: 'postalCodeGeneralize', basis: 'address' });
    }
    expect(ruleOf('Contact.Date_Naissance__c')).toEqual({
      generator: 'dateMonthStart',
      basis: 'detector',
    });
    expect(ruleOf('Case.SuppliedCompany')).toEqual({ generator: 'companyName', basis: 'company' });
    // What gives back a company: a text redact recognizes nothing in went out
    // as the source held it.
    expect(ruleOf('Account.Tradestyle')).toEqual({ generator: 'companyName', basis: 'company' });
    expect(ruleOf('Account.TickerSymbol')).toEqual({ generator: 'clear', basis: 'other' });
    expect(ruleOf('Account.Website')).toEqual({ generator: 'clear', basis: 'other' });
    // A short text nothing names personal is redacted, as a subject is.
    expect(ruleOf('Contact.Department')).toEqual({ generator: 'redact', basis: 'text' });
    expect([...named.personal].sort()).toEqual([
      'Account.PersonAssistantName',
      'Contact.Adresse__c',
      'Contact.AssistantName',
      'Contact.Code_Postal__c',
      'Contact.Date_Naissance__c',
      'Contact.Ort__c',
      'Contact.PLZ__c',
      'Contact.Spouse_Name__c',
      'Contact.Strasse__c',
      'Contact.Street__c',
      'Contact.Suffix',
      'Contact.Ville__c',
      'Contact.Zip__c',
    ]);
    expect(approvalReadingOf(named, 'Contact.Date_Naissance__c')).toBe('personal');
  });

  it('draws a first name for a field that says one, whatever its language, and a last name for any other person’s name', () => {
    const names = {
      FirstName: 'firstName',
      Prenom__c: 'firstName',
      Vorname__c: 'firstName',
      Patient_First_Name__c: 'firstName',
      LastName: 'lastName',
      // "First" says which contact, not which name.
      First_Contact_Name__c: 'lastName',
    };
    const drafted = draftRules(
      [
        {
          objectApiName: 'Contact',
          fields: Object.keys(names).map((name) => field(name, 'string')),
          classified: new Map(),
        },
      ],
      detector,
    );

    for (const [name, generator] of Object.entries(names)) {
      expect(drafted.rules.get(`Contact.${name}`)?.generator, name).toBe(generator);
    }
  });

  it('leaves out the fields the configuration excludes from the extraction', () => {
    const excluded = draftRules([opportunity], detector, { Opportunity: ['Amount'] });
    expect(excluded.rules.has('Opportunity.Amount')).toBe(false);
    expect(excluded.rules.has('Opportunity.CloseDate')).toBe(true);
  });

  it('drafts an object the org would not classify from the detector alone, and names it', () => {
    const refused = draftRules(
      [{ ...contact, classified: new Map(), refused: 'INSUFFICIENT_ACCESS' }],
      detector,
    );
    expect(refused.rules.get('Contact.Email')).toEqual({ generator: 'email', basis: 'detector' });
    expect(refused.rules.get('Contact.Loyalty_Code__c')).toEqual({
      generator: 'redact',
      basis: 'text',
    });
    expect(refused.refused).toEqual([{ objectApiName: 'Contact', message: 'INSUFFICIENT_ACCESS' }]);
  });
});

describe('withDraftRules', () => {
  const draft = draftRules([opportunity, contact], detector);

  it('writes a new file at 1.0.0 with every rule drafted, sorted', () => {
    const result = withDraftRules(undefined, draft);

    expect(result.created).toBe(true);
    expect(result.rulesVersion).toBe('1.0.0');
    expect(result.added).toEqual([...draft.rules.keys()].sort());
    expect(Object.keys(result.payload.rules as object)).toEqual(result.added);
    expect(parsePseudonymRules(result.payload).rules['Opportunity.Amount']).toEqual({
      generator: 'clear',
      proposed: 'keep',
      basis: 'value',
    });
  });

  it("keeps every rule and key of a file, adds the others, moves its version on, and names a keep the org's read takes for personal", () => {
    const onDisk = {
      $comment: 'Reviewed with the data protection officer.',
      rulesVersion: '2.3.1',
      rules: {
        'Contact.Email': { generator: 'keep', approved: true },
        'Opportunity.Amount': { generator: 'keep', approved: true, comment: 'theirs' },
      },
    };
    const result = withDraftRules(onDisk, draft);

    expect(result.created).toBe(false);
    expect(result.rulesVersion).toBe('2.4.0');
    expect(result.payload.$comment).toBe(onDisk.$comment);
    expect(result.alreadyRuled).toEqual(['Contact.Email', 'Opportunity.Amount']);
    expect(result.added).not.toContain('Contact.Email');
    expect(result.keptButPersonal).toEqual(['Contact.Email']);
    const rules = parsePseudonymRules(result.payload).rules;
    expect(rules['Opportunity.Amount']).toEqual({
      generator: 'keep',
      approved: true,
      comment: 'theirs',
    });
    expect(rules['Contact.Description']).toEqual({ generator: 'redact', basis: 'text' });
  });

  it('leaves the version as it was when the file rules every field already', () => {
    const full = withDraftRules(undefined, draft);
    const again = withDraftRules(full.payload, draft);

    expect(again.added).toEqual([]);
    expect(again.rulesVersion).toBe('1.0.0');
  });

  it('refuses to draft into a file that is no rules file, rather than write over it', () => {
    expect(() => withDraftRules({ rules: {} }, draft)).toThrow(RulesFileError);
  });
});

describe('withKeepApproved', () => {
  const draft = draftRules([opportunity, contact], detector);
  const drafted = withDraftRules(undefined, draft).payload;
  const at = '2026-12-03T10:00:00.000Z';

  it('approves the keeps the org still reads as nothing personal, with who and when', () => {
    const result = withKeepApproved(
      drafted,
      ['Opportunity.Amount', 'Opportunity.CloseDate'],
      (key) => approvalReadingOf(draft, key),
      { by: 'reviewer', at },
    );

    expect(result.approved).toEqual(['Opportunity.Amount', 'Opportunity.CloseDate']);
    expect(result.rulesVersion).toBe('1.1.0');
    const rules = parsePseudonymRules(result.payload).rules;
    expect(rules['Opportunity.Amount']).toEqual({
      generator: 'keep',
      approved: true,
      approvedBy: 'reviewer',
      approvedAt: at,
      basis: 'value',
    });
    expect(rules['Opportunity.Probability']).toEqual({
      generator: 'clear',
      proposed: 'keep',
      basis: 'value',
    });
  });

  it('approves every proposal when none is named', () => {
    const result = withKeepApproved(drafted, undefined, (key) => approvalReadingOf(draft, key), {
      by: 'reviewer',
      at,
    });

    expect(result.approved).toEqual([
      'Contact.HasOptedOutOfEmail',
      'Contact.LeadSource',
      'Opportunity.Amount',
      'Opportunity.CloseDate',
      'Opportunity.Probability',
    ]);
  });

  it('approves none the org now takes for personal or cannot say of, nor a field with no proposal', () => {
    // Since the draft, an admin classified the amount, and the org would not
    // say how it classifies contacts.
    const now = draftRules(
      [
        { ...opportunity, classified: new Map([['amount', { name: 'Amount' }]]) },
        { ...contact, refused: 'INSUFFICIENT_ACCESS' },
      ],
      detector,
    );
    const result = withKeepApproved(
      drafted,
      ['Opportunity.Amount', 'Contact.LeadSource', 'Opportunity.Name', 'Case.Status'],
      (key) => approvalReadingOf(now, key),
      { by: 'reviewer', at },
    );

    expect(result.approved).toEqual([]);
    expect(result.personal).toEqual(['Opportunity.Amount']);
    expect(result.unread).toEqual(['Contact.LeadSource']);
    expect(result.notPending).toEqual(['Case.Status', 'Opportunity.Name']);
    expect(result.rulesVersion).toBe('1.0.0');
    expect(parsePseudonymRules(result.payload).rules['Opportunity.Amount'].proposed).toBe('keep');
  });

  it('approves none the org no longer proposes keeping', () => {
    const now = draftRules(
      [{ ...opportunity, fields: opportunity.fields.filter((f) => f.name !== 'Probability') }],
      detector,
    );
    const result = withKeepApproved(
      drafted,
      ['Opportunity.Probability'],
      (key) => approvalReadingOf(now, key),
      { by: 'reviewer', at },
    );

    expect(result.notProposed).toEqual(['Opportunity.Probability']);
    expect(result.approved).toEqual([]);
  });
});

describe('rulesReviewOf', () => {
  it('lists the rules by object, each with its status, why it was drafted and who approved it', () => {
    const rules = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Opportunity.Amount': { generator: 'clear', proposed: 'keep', basis: 'value' },
        'Contact.Email': { generator: 'email', basis: 'detector' },
        'Opportunity.CloseDate': {
          generator: 'keep',
          approved: true,
          approvedBy: 'reviewer',
          approvedAt: '2026-12-03T10:00:00.000Z',
        },
      },
    });

    expect(rulesReviewOf(rules)).toEqual([
      {
        objectApiName: 'Contact',
        rules: [{ field: 'Email', generator: 'email', status: 'ruled', basis: 'detector' }],
      },
      {
        objectApiName: 'Opportunity',
        rules: [
          { field: 'Amount', generator: 'clear', status: 'proposed', basis: 'value' },
          {
            field: 'CloseDate',
            generator: 'keep',
            status: 'approved',
            approvedBy: 'reviewer',
            approvedAt: '2026-12-03T10:00:00.000Z',
          },
        ],
      },
    ]);
  });
});

describe('the Name of an object whose own fields say its records are people', () => {
  const object = (objectApiName: string): DraftObject => ({
    objectApiName,
    fields: [field('Name', 'string'), field('DOB__c', 'date'), field('First_Name__c', 'string')],
    classified: new Map(),
  });
  const draft = draftRules([object('Patient__c'), object('Invoice__c')], detector);

  it('is given a person’s whole name, and the draft names the object', () => {
    expect(draft.rules.get('Patient__c.Name')).toEqual({
      generator: 'fullName',
      basis: 'detector',
    });
    expect(draft.rules.get('Invoice__c.Name')?.generator).toBe('redact');
    expect(withDraftRules(undefined, draft).personObjects).toEqual(['Patient__c']);
  });

  it('is left as the file already rules it, and is not named', () => {
    const file = { rulesVersion: '1.0.0', rules: { 'Patient__c.Name': { generator: 'clear' } } };
    expect(withDraftRules(file, draft)).toMatchObject({
      personObjects: [],
      alreadyRuled: ['Patient__c.Name'],
    });
  });
});
