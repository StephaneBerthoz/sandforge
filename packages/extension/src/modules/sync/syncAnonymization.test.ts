import { describe, it, expect, vi } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import type { OrgClassificationRead } from '../../core/precheck/readOrgClassification.js';
import { DeterministicPseudonymizer } from '../frozendataset/DeterministicPseudonymizer.js';
import { fingerprintOf } from '../frozendataset/FrozenSalt.js';
import {
  SyncRunAnonymizer,
  anonymizeSyncRow,
  classifiedTargetsOf,
  shortTextsReadOf,
  syncAnonymizationLines,
  syncAnonymizedFieldsOf,
  syncAnonymizes,
  syncMatchedOn,
  syncTreatmentOf,
  withShortTextsApart,
} from './syncAnonymization.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import {
  COMPUTED_NUMBERS,
  isFictional,
  LOOK_ALIKES,
  numberField,
  PERSONAL_NUMBERS,
  PHONE_NUMBERS,
  rowOf,
  type NumberField,
} from '../../test/numberFields.js';

const SALT = 'a-team-salt-of-sixteen-characters';

/** The target's Contact, as its describe gives it. */
const CONTACT = targetWriteFieldsOf({
  name: 'Contact',
  fields: [
    { name: 'Id', type: 'id', createable: false },
    { name: 'FirstName', type: 'string', createable: true, length: 40 },
    { name: 'LastName', type: 'string', createable: true, length: 80 },
    { name: 'Email', type: 'email', createable: true, length: 80 },
    { name: 'Phone', type: 'phone', createable: true, length: 40 },
    { name: 'Title', type: 'string', createable: true, length: 128 },
    { name: 'MailingStreet', type: 'textarea', createable: true, length: 255 },
    { name: 'MailingCity', type: 'string', createable: true, length: 40 },
    { name: 'MailingPostalCode', type: 'string', createable: true, length: 20 },
    { name: 'MailingCountry', type: 'string', createable: true, length: 80 },
    { name: 'Birthdate', type: 'date', createable: true },
    { name: 'Description', type: 'textarea', createable: true, length: 32000 },
    { name: 'AccountId', type: 'reference', createable: true, referenceTo: ['Account'] },
    { name: 'HasOptedOutOfEmail', type: 'boolean', createable: true },
    { name: 'Badge__c', type: 'string', createable: true, length: 20 },
    { name: 'Ext_Email__c', type: 'email', createable: true, length: 80 },
    { name: 'Name', type: 'string', createable: false },
  ],
});

/** A Contact object of a configuration. */
function contactConfig(over: Partial<SyncObjectConfig> = {}): SyncObjectConfig {
  return {
    objectApiName: 'Contact',
    operation: 'upsert',
    externalIdField: 'Ext_Email__c',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 0,
    ...over,
  };
}

/** A read of the source's classification: `Badge__c` classified PII on Contact, Lead refused. */
function classificationRead(): OrgClassificationRead {
  return {
    objects: new Map([
      [
        'Contact',
        {
          fields: new Map([
            [
              'badge__c',
              {
                name: 'Badge__c',
                classification: { complianceGroups: ['GDPR'], classification: 'PII' as const },
              },
            ],
          ]),
        },
      ],
      ['Lead', { fields: new Map(), refused: 'INSUFFICIENT_ACCESS' }],
    ]),
    requests: 1,
  };
}

describe('syncAnonymizes', () => {
  it('anonymizes in the mode everything a configuration that says nothing, and as it says otherwise', () => {
    expect(syncAnonymizes({}, 'everything')).toBe(true);
    expect(syncAnonymizes({}, 'standard')).toBe(false);
    expect(syncAnonymizes({}, undefined)).toBe(false);
    expect(syncAnonymizes({ anonymize: true }, 'standard')).toBe(true);
    expect(syncAnonymizes({ anonymize: false }, 'everything')).toBe(false);
  });
});

describe('syncTreatmentOf', () => {
  it('draws names, companies, emails and phone numbers with the generators of the Frozen dataset', () => {
    expect(syncTreatmentOf('Contact', { name: 'FirstName', type: 'string' })).toEqual({
      generator: 'firstName',
    });
    expect(syncTreatmentOf('Contact', { name: 'LastName', type: 'string' })).toEqual({
      generator: 'lastName',
    });
    expect(syncTreatmentOf('Account', { name: 'Name', type: 'string' })).toEqual({
      generator: 'companyName',
    });
    expect(syncTreatmentOf('Lead', { name: 'Company', type: 'string' })).toEqual({
      generator: 'companyName',
    });
    expect(syncTreatmentOf('Contact', { name: 'Email', type: 'email' })).toEqual({
      generator: 'email',
    });
    expect(syncTreatmentOf('EmailMessage', { name: 'ToAddress', type: 'textarea' })).toEqual({
      generator: 'email',
    });
    expect(syncTreatmentOf('Contact', { name: 'MobilePhone', type: 'phone' })).toEqual({
      generator: 'phoneE164',
    });
  });

  it("empties a website and a company's numbers, and draws a company for the name it trades under", () => {
    for (const [name, type] of [
      ['Website', 'url'],
      ['TickerSymbol', 'string'],
      ['DunsNumber', 'string'],
    ] as const) {
      expect(syncTreatmentOf('Account', { name, type }), name).toBe('empty');
    }
    expect(syncTreatmentOf('Account', { name: 'Tradestyle', type: 'string' })).toEqual({
      generator: 'companyName',
    });
  });

  it("draws a last name for a quote's names, for a full name and for a name beside who it is", () => {
    for (const [object, name] of [
      ['Quote', 'QuoteToName'],
      ['Quote', 'ShippingName'],
      ['Contact', 'Full_Name__c'],
      ['Contact', 'Spouse_Name__c'],
      ['MessagingEndUser', 'Name'],
    ] as const) {
      expect(syncTreatmentOf(object, { name, type: 'string' }), name).toEqual({
        generator: 'lastName',
      });
    }
  });

  it("draws a first name for a first name's fields, whichever and whosever it is, and a last name for any other name", () => {
    // "first" alone drew a first name for a first applicant's last name, and a
    // last name for a prénom: one value took two pseudonyms by its field.
    for (const name of [
      'Prenom__c',
      'Vorname__c',
      'Vornamen__c',
      'First_Name__c',
      'Customer_First_Name__c',
      // Which first name it is, and whose: no other name.
      'FirstNameLocal',
      'Preferred_First_Name__c',
      'Legal_First_Name__c',
      'Informal_First_Name__c',
      'Prenom_Usuel__c',
      'Spouse_First_Name__c',
      // Named by no word the detector knew, each took a code's characters redrawn.
      'Given_Name__c',
      'Voornaam__c',
      'Primer_Nombre__c',
      'Primeiro_Nome__c',
      // Read beside the last name they go with.
      'Nombre__c',
      'Nombre_Contacto__c',
      'Nome__c',
    ]) {
      expect(syncTreatmentOf('Contact', { name, type: 'string' }), name).toEqual({
        generator: 'firstName',
      });
    }
    for (const name of [
      'First_Applicant_Last_Name__c',
      'Nom_Prenom__c',
      'VornameName__c',
      'Prenom_Patronyme__c',
      'FirstName_Alias__c',
      'Legal_Last_Name__c',
      'Spouse_Prenom_Nom__c',
      'Achternaam__c',
      'Voornaam_Achternaam__c',
      'Apellido_Paterno__c',
      'Cognome__c',
      'Familienname__c',
      'Nom__c',
    ]) {
      expect(syncTreatmentOf('Contact', { name, type: 'string' }), name).toEqual({
        generator: 'lastName',
      });
    }
  });

  it('draws an address and a number for a text named for one in another language than English and French', () => {
    const drawn = (name: string) => syncTreatmentOf('Contact', { name, type: 'string' });
    for (const name of ['Telefono__c', 'Handynummer__c', 'Celular__c', 'Cellulare__c']) {
      expect(drawn(name), name).toEqual({ generator: 'phoneE164' });
    }
    expect(drawn('Correo_Electronico__c')).toEqual({ generator: 'email' });
  });

  it('generalizes a postal code, rounds coordinates, and empties the other parts of an address and a birthdate', () => {
    expect(syncTreatmentOf('Contact', { name: 'MailingPostalCode', type: 'string' })).toEqual({
      generator: 'postalCodeGeneralize',
    });
    for (const name of [
      'Code_Postal__c',
      'CodePostal__c',
      'Code_Postal_Facturation__c',
      'PLZ__c',
      'CAP__c',
      'CEP_Entrega__c',
    ]) {
      expect(syncTreatmentOf('Contact', { name, type: 'string' }), name).toEqual({
        generator: 'postalCodeGeneralize',
      });
    }
    expect(syncTreatmentOf('Contact', { name: 'MailingLatitude', type: 'double' })).toEqual({
      generator: 'geoRound1',
    });
    expect(syncTreatmentOf('Contact', { name: 'MailingStreet', type: 'textarea' })).toBe('empty');
    expect(syncTreatmentOf('Contact', { name: 'MailingCity', type: 'string' })).toBe('empty');
    expect(syncTreatmentOf('Contact', { name: 'PLZ_Ort__c', type: 'string' })).toBe('empty');
    expect(syncTreatmentOf('Contact', { name: 'Indirizzo__c', type: 'string' })).toBe('empty');
    expect(syncTreatmentOf('Contact', { name: 'MailingCountryCode', type: 'picklist' })).toBe(
      'empty',
    );
    expect(syncTreatmentOf('Contact', { name: 'Birthdate', type: 'date' })).toBe('empty');
  });

  it('writes the parts of an address an admin added, and those only their compound names, as those of a standard one', () => {
    expect(syncTreatmentOf('Contact', { name: 'Home__PostalCode__s', type: 'string' })).toEqual({
      generator: 'postalCodeGeneralize',
    });
    for (const name of ['Home__Longitude__s', 'Geo_Longitude__c']) {
      expect(syncTreatmentOf('Contact', { name, type: 'double' }), name).toEqual({
        generator: 'geoRound1',
      });
    }
    for (const [name, type] of [
      ['Home__Street__s', 'textarea'],
      ['Home__City__s', 'string'],
      ['Home__CountryCode__s', 'picklist'],
      ['QuoteToCity', 'string'],
      ['DrivingDirections', 'string'],
    ] as const) {
      expect(syncTreatmentOf('Quote', { name, type }), name).toBe('empty');
    }
    expect(
      syncTreatmentOf('X', { name: 'DropTown', type: 'string', compoundFieldName: 'DropAddress' }),
    ).toBe('empty');
    expect(
      syncAnonymizedFieldsOf(
        { objectApiName: 'X', fieldMappings: [] },
        targetWriteFieldsOf({
          fields: [
            {
              name: 'DropTown',
              type: 'string',
              createable: true,
              compoundFieldName: 'DropAddress',
            },
            { name: 'Town', type: 'string', createable: true },
          ],
        }),
        new Map(),
        'Id',
      ).fields.map((field) => field.name),
    ).toEqual(['DropTown']);
  });

  it('redacts a long text, and redraws the shape of any other text the detector or the org names', () => {
    expect(syncTreatmentOf('Contact', { name: 'Description', type: 'textarea' })).toBe('redact');
    expect(syncTreatmentOf('Contact', { name: 'SSN__c', type: 'string' })).toEqual({
      generator: 'contractNumber',
    });
    expect(syncTreatmentOf('Contact', { name: 'Badge__c', type: 'string' }, 'PII')).toEqual({
      generator: 'contractNumber',
    });
    expect(syncTreatmentOf('Contact', { name: 'Salutation', type: 'picklist' })).toBe('empty');
    expect(syncTreatmentOf('Contact', { name: 'Hired__c', type: 'date' }, 'PII')).toEqual({
      generator: 'dateShift',
    });
  });
});

describe('classifiedTargetsOf', () => {
  it('carries a classified field to the target field its mapping writes, and drops one excluded', () => {
    const classified = new Map([
      ['badge__c', 'PII' as const],
      ['secret__c', 'PCI' as const],
      ['dropped__c', 'PII' as const],
    ]);
    const targets = classifiedTargetsOf(
      {
        fieldMappings: [{ sourceField: 'Secret__c', targetField: 'Hidden__c', type: 'rename' }],
        excludedFields: ['Dropped__c'],
      },
      classified,
    );
    expect([...targets]).toEqual([
      ['badge__c', 'PII'],
      ['hidden__c', 'PCI'],
    ]);
  });
});

describe('syncAnonymizedFieldsOf', () => {
  it('names every personal field the write carries, but the lookups, the match field and a constant mapping', () => {
    const selected = syncAnonymizedFieldsOf(
      contactConfig({
        fieldMappings: [{ sourceField: 'Title', targetField: 'MailingCity', type: 'constant' }],
      }),
      CONTACT,
      new Map([['badge__c', 'PII' as const]]),
      'Ext_Email__c',
    );

    expect(selected.fields.map((field) => field.name)).toEqual([
      'FirstName',
      'LastName',
      'Email',
      'Phone',
      'MailingStreet',
      'MailingPostalCode',
      'MailingCountry',
      'Birthdate',
      'Description',
      'Badge__c',
    ]);
    // The upsert finds the target's records by it: written as read, and said.
    expect(selected.matchedAsRead).toEqual(['Ext_Email__c']);
  });

  it('leaves every field of a key of fields as read, and names each', () => {
    const selected = syncAnonymizedFieldsOf(contactConfig(), CONTACT, new Map(), [
      'LastName',
      'email',
    ]);

    const names = selected.fields.map((field) => field.name);
    expect(names).not.toContain('LastName');
    expect(names).not.toContain('Email');
    expect(names).toContain('FirstName');
    expect(selected.matchedAsRead).toEqual(['LastName', 'Email']);
  });

  it('names as written as read a personal field the target holds unique, which a write may match on, rather than copying it unsaid', () => {
    // The detector does not name a key by the words of its API name, nor by
    // a French social security number: the run writes it as the source holds
    // it, and the plan says so.
    const target = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        { name: 'Id', type: 'id', createable: false },
        { name: 'Customer_SSN__c', type: 'string', createable: true, length: 11, unique: true },
        { name: 'NIR__c', type: 'string', createable: true, length: 15, unique: true },
        { name: 'Passport_Number__c', type: 'string', createable: true, length: 20 },
        { name: 'Ext_Email__c', type: 'email', createable: true, length: 80 },
      ],
    });

    const selected = syncAnonymizedFieldsOf(contactConfig(), target, new Map(), 'Ext_Email__c');

    expect(selected.fields.map((field) => field.name)).toEqual(['Passport_Number__c']);
    expect(selected.keysAsRead).toEqual(['Customer_SSN__c', 'NIR__c']);
    expect(selected.matchedAsRead).toEqual(['Ext_Email__c']);
  });

  it('makes up what the target requires where it would be written empty, and empties the rest', () => {
    const target = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        { name: 'Id', type: 'id', createable: false },
        { name: 'Birth_Date__c', type: 'date', createable: true, nillable: false },
        { name: 'Company_Website__c', type: 'url', createable: true, length: 255, nillable: false },
        { name: 'Birthdate', type: 'date', createable: true, nillable: true },
        { name: 'MailingStateCode', type: 'picklist', createable: true, nillable: false },
      ],
    });
    const { fields } = syncAnonymizedFieldsOf(contactConfig(), target, new Map(), 'Id');
    const row: Record<string, unknown> = {
      Birth_Date__c: '1984-02-09',
      Company_Website__c: 'https://www.quenneville.example',
      Birthdate: '1984-02-09',
      MailingStateCode: 'OR',
    };

    anonymizeSyncRow(
      row,
      fields,
      new DeterministicPseudonymizer('a'.repeat(64)),
      () => '1f0c9a2b77',
    );

    expect(row).toEqual({
      Birth_Date__c: '1970-01-01',
      Company_Website__c: 'https://example.invalid/1f0c9a2b',
      Birthdate: null,
      MailingStateCode: null,
    });
  });

  it('replaces in the texts of a row the web address it empties there, and no other link', () => {
    const target = targetWriteFieldsOf({
      name: 'Account',
      fields: [
        { name: 'Id', type: 'id', createable: false },
        { name: 'Website', type: 'url', createable: true, length: 255, nillable: true },
        { name: 'Reference__c', type: 'string', createable: true, length: 255 },
        { name: 'Description', type: 'textarea', createable: true, length: 32_000 },
      ],
    });
    const { fields, texts } = syncAnonymizedFieldsOf(
      { ...contactConfig(), objectApiName: 'Account' },
      target,
      new Map(),
      'Id',
    );
    const row: Record<string, unknown> = {
      Website: 'https://www.quenneville.example',
      Reference__c: 'quenneville.example/, https://shop.quenneville.example',
      Description: 'On http://quenneville.example.',
    };

    anonymizeSyncRow(
      row,
      fields,
      new DeterministicPseudonymizer('a'.repeat(64)),
      () => '1f0c9a2b77',
      texts,
    );

    expect(row).toEqual({
      Website: null,
      Reference__c: '[REDACTED], https://shop.quenneville.example',
      Description: 'On [REDACTED].',
    });
  });

  it('writes as read, and says, a unique field that holds a whole name: the few made-up ones would give two people one key', () => {
    const target = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        { name: 'Full_Name__c', type: 'string', createable: true, length: 80, unique: true },
        { name: 'Spouse_Name__c', type: 'string', createable: true, length: 80 },
        { name: 'Ext_Id__c', type: 'string', createable: true, length: 80, externalId: true },
      ],
    });

    const selected = syncAnonymizedFieldsOf(contactConfig(), target, new Map(), 'Ext_Id__c');

    expect(selected.keysAsRead).toEqual(['Full_Name__c']);
    expect(selected.fields.map((field) => field.name)).toEqual(['Spouse_Name__c']);

    // Classified by the org, it is written over all the same, letter by letter.
    const classified = syncAnonymizedFieldsOf(
      contactConfig(),
      target,
      new Map([['full_name__c', 'PII']]),
      'Ext_Id__c',
    );
    expect(classified.keysAsRead).toBeUndefined();
    expect(classified.fields).toEqual([
      {
        name: 'Full_Name__c',
        treatment: { generator: 'contractNumber' },
        length: 80,
        takes: { type: 'string', length: 80, unique: true },
      },
      { name: 'Spouse_Name__c', treatment: { generator: 'lastName' }, length: 80 },
    ]);
  });

  it('names among the match fields a unique key the write matches on, whatever named it', () => {
    const target = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        { name: 'Customer_SSN__c', type: 'string', createable: true, length: 11, unique: true },
        { name: 'LastName', type: 'string', createable: true, length: 80 },
      ],
    });

    const selected = syncAnonymizedFieldsOf(
      contactConfig({ externalIdField: 'Customer_SSN__c' }),
      target,
      new Map(),
      'Customer_SSN__c',
    );

    expect(selected.matchedAsRead).toEqual(['Customer_SSN__c']);
    expect(selected.keysAsRead).toBeUndefined();
    expect(selected.fields.map((field) => field.name)).toEqual(['LastName']);
  });

  it('reads the short texts no rule names, never a match field, a key, a constant mapping or a picklist', () => {
    const target = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        { name: 'Id', type: 'id', createable: false },
        { name: 'LastName', type: 'string', createable: true, length: 80 },
        { name: 'Reference__c', type: 'string', createable: true, length: 255 },
        { name: 'Title', type: 'string', createable: true, length: 128 },
        // As a describe gives an External ID: a field an upsert may match on.
        {
          name: 'Legacy_Key__c',
          type: 'string',
          createable: true,
          length: 20,
          externalId: true,
          idLookup: true,
        },
        { name: 'Badge__c', type: 'string', createable: true, length: 20, unique: true },
        { name: 'Match_Code__c', type: 'string', createable: true, length: 20 },
        { name: 'Constant__c', type: 'string', createable: true, length: 20 },
        { name: 'Level__c', type: 'picklist', createable: true },
        // A text beside the values it offers, as a task's subject is.
        { name: 'Subject', type: 'combobox', createable: true, length: 255 },
        { name: 'Classified__c', type: 'string', createable: true, length: 40 },
        { name: 'Stamp__c', type: 'string', createable: false, length: 40 },
      ],
    });

    const selected = syncAnonymizedFieldsOf(
      contactConfig({
        fieldMappings: [{ sourceField: 'Title', targetField: 'Constant__c', type: 'constant' }],
      }),
      target,
      new Map([['classified__c', 'PII' as const]]),
      ['Match_Code__c'],
    );

    expect(selected.texts).toEqual([
      { name: 'Reference__c', treatment: 'redact', length: 255 },
      { name: 'Title', treatment: 'redact', length: 128 },
      { name: 'Subject', treatment: 'redact', length: 255 },
    ]);
    expect(selected.fields.map((field) => field.name)).toEqual(['LastName', 'Classified__c']);
  });
});

describe('a text the target marks as one an upsert may match on', () => {
  const name = (over: object = {}) => ({
    name: 'Name',
    type: 'string',
    createable: true,
    length: 120,
    idLookup: true,
    ...over,
  });
  /** The names an org's describe marks `idLookup`, and none of them an External ID. */
  const MARKED: ReadonlyArray<[object: string, field: string]> = [
    ['Opportunity', 'Name'],
    ['Quote', 'Name'],
    ['Asset', 'Name'],
    ['Campaign', 'Name'],
    ['Entitlement', 'Name'],
    ['Order', 'OrderReferenceNumber'],
    ['Visit__c', 'Name'],
  ];
  const textsOf = (object: string, matchedOn: string | string[], over: object = {}) =>
    syncAnonymizedFieldsOf(
      contactConfig({ objectApiName: object }),
      targetWriteFieldsOf({ name: object, fields: [name(over)] }),
      new Map(),
      matchedOn,
    ).texts?.map((field) => field.name);

  it.each(MARKED)('is read, in %s.%s, by a run that does not match on it', (object, field) => {
    expect(textsOf(object, 'Id', { name: field })).toEqual([field]);
    expect(textsOf(object, 'Ext_Id__c', { name: field })).toEqual([field]);
  });

  it.each(MARKED)(
    'is left, in %s.%s, by a run that matches on it, in any case',
    (object, field) => {
      expect(textsOf(object, field, { name: field })).toBeUndefined();
      expect(textsOf(object, ['StageName', field.toLowerCase()], { name: field })).toBeUndefined();
    },
  );

  it('is left where the target holds it unique, or an External ID', () => {
    expect(textsOf('Opportunity', 'Id', { unique: true })).toBeUndefined();
    expect(textsOf('Opportunity', 'Id', { externalId: true })).toBeUndefined();
  });
});

describe('what the write of an object finds its record by', () => {
  it('is its External ID in an upsert, the fields of its key, and its id in any other write', () => {
    const named = (over: Partial<SyncObjectConfig>) =>
      syncMatchedOn(contactConfig({ externalIdField: 'Name', ...over }));
    expect(named({ operation: 'upsert' })).toBe('Name');
    expect(named({ operation: 'upsert', externalIdField: undefined })).toBe('Id');
    // A key left beside them finds nothing: an insert looks for no record, an update goes by id.
    expect(named({ operation: 'insert' })).toBe('Id');
    expect(named({ operation: 'update' })).toBe('Id');
    expect(
      named({ operation: 'update', externalIdField: undefined, matchKey: ['Name', 'StageName'] }),
    ).toEqual(['Name', 'StageName']);
  });
});

describe('the checkboxes that say something of a person', () => {
  const box = (name: string, label = name) => ({
    name,
    label,
    type: 'boolean',
    createable: true,
    nillable: false,
  });
  const target = targetWriteFieldsOf({
    name: 'Contact',
    fields: [
      box('Has_Disability__c'),
      box('Flag_3__c', 'Union membership'),
      box('Flag_9__c'),
      box('Religion_Opt_Out__c'),
      box('Passport_Verified__c', 'Passport Verified'),
      box('Active__c'),
      { ...box('Computed__c', 'Declared disability'), createable: false },
      box('Set_By_Mapping__c', 'Nationality'),
    ],
  });
  const config = contactConfig({
    fieldMappings: [
      {
        sourceField: '',
        targetField: 'Set_By_Mapping__c',
        type: 'constant',
      },
    ],
  });
  const chosen = () =>
    syncAnonymizedFieldsOf(config, target, new Map([['flag_9__c', 'PII' as const]]), 'Id');

  it('are unticked by their name, their label or the classification, and an opt-out is named and left', () => {
    const { fields, optOuts } = chosen();
    expect(fields.map(({ name, treatment }) => [name, treatment])).toEqual([
      ['Has_Disability__c', 'untick'],
      ['Flag_3__c', 'untick'],
      ['Flag_9__c', 'untick'],
    ]);
    expect(optOuts).toEqual(['Religion_Opt_Out__c']);
  });

  it('go unticked in the row, those ticked alone counted, and what is no such checkbox as read', () => {
    const row = {
      Has_Disability__c: true,
      Flag_3__c: 'true',
      Flag_9__c: false,
      Religion_Opt_Out__c: true,
      Passport_Verified__c: true,
      Active__c: true,
      Set_By_Mapping__c: true,
    };
    const changed = anonymizeSyncRow(
      row,
      chosen().fields,
      new DeterministicPseudonymizer(SALT),
      (input) => input,
    );
    expect(row).toEqual({
      Has_Disability__c: false,
      Flag_3__c: false,
      Flag_9__c: false,
      Religion_Opt_Out__c: true,
      Passport_Verified__c: true,
      Active__c: true,
      Set_By_Mapping__c: true,
    });
    expect(changed).toBe(2);
  });

  it('are named by the run: the fields anonymized, and the opt-outs written as read', async () => {
    const run = await SyncRunAnonymizer.begin({ mode: 'everything' }, ['Contact']);
    run.anonymize(config, target, 'Id', [{ Has_Disability__c: true, Religion_Opt_Out__c: true }]);
    const report = run.report(true);
    expect(report.fields).toEqual({ Contact: ['Flag_3__c', 'Has_Disability__c'] });
    expect(report.optOuts).toEqual({ Contact: ['Religion_Opt_Out__c'] });
    expect(syncAnonymizationLines(report)).toContain(
      '  left as it is: Contact.Religion_Opt_Out__c, which says what the person chose (an opt-out, ' +
        'a refusal or a consent): unticked, the record would say they chose otherwise',
    );
  });

  it('leave a refusal the org classifies as read, whatever its words, and name it', () => {
    const refusals = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        box('Opposition_Demarchage__c', 'Opposition au démarchage'),
        box('Refus_Contact__c', "Refuse d'être contacté"),
        box('Do_Not_Contact__c'),
        box('Has_Allergy__c'),
      ],
    });
    const classified = new Map(
      ['opposition_demarchage__c', 'refus_contact__c', 'do_not_contact__c', 'has_allergy__c'].map(
        (name) => [name, 'PII' as const],
      ),
    );
    const { fields, optOuts } = syncAnonymizedFieldsOf(contactConfig(), refusals, classified, 'Id');
    const row = {
      Opposition_Demarchage__c: true,
      Refus_Contact__c: true,
      Do_Not_Contact__c: true,
      Has_Allergy__c: true,
    };
    anonymizeSyncRow(row, fields, new DeterministicPseudonymizer(SALT), (input) => input);
    expect(row).toEqual({
      Opposition_Demarchage__c: true,
      Refus_Contact__c: true,
      Do_Not_Contact__c: true,
      Has_Allergy__c: false,
    });
    expect(optOuts).toEqual(['Opposition_Demarchage__c', 'Refus_Contact__c', 'Do_Not_Contact__c']);
  });
});

describe('anonymizeSyncRow', () => {
  const pseudonyms = new DeterministicPseudonymizer(SALT);
  const digest = (input: string): string => `d${input.length}`;
  const fields = syncAnonymizedFieldsOf(contactConfig(), CONTACT, new Map(), 'Ext_Email__c').fields;

  it('gives a value the same pseudonym on every row, and leaves what holds none', () => {
    const one: Record<string, unknown> = {
      FirstName: 'Jane',
      LastName: 'Doe',
      Email: 'jane@acme.com',
      Phone: '+1 415 555 0100',
      Title: 'Buyer',
      MailingPostalCode: '75012',
      MailingCity: 'Paris',
      Birthdate: '1980-04-12',
      Ext_Email__c: 'jane@acme.com',
    };
    const two: Record<string, unknown> = { LastName: 'Doe', Email: 'jane@acme.com', Phone: null };

    const changed = anonymizeSyncRow(one, fields, pseudonyms, digest);
    anonymizeSyncRow(two, fields, pseudonyms, digest);

    expect(one).toEqual({
      FirstName: pseudonyms.pseudonymize('firstName', 'Jane'),
      LastName: pseudonyms.pseudonymize('lastName', 'Doe'),
      Email: pseudonyms.pseudonymize('email', 'jane@acme.com'),
      Phone: pseudonyms.pseudonymize('phoneE164', '+1 415 555 0100'),
      Title: 'Buyer',
      MailingPostalCode: '75000',
      MailingCity: null,
      Birthdate: null,
      Ext_Email__c: 'jane@acme.com',
    });
    expect(String(one.Email)).toMatch(/^user-[0-9a-f]{8}@example\.invalid$/);
    expect(changed).toBe(7);
    expect(two).toEqual({ LastName: one.LastName, Email: one.Email, Phone: null });
  });

  it('writes no letter of a name the org classifies, in whatever script it is typed', () => {
    const badge = syncAnonymizedFieldsOf(
      contactConfig(),
      CONTACT,
      new Map([['badge__c', 'PII' as const]]),
      'Ext_Email__c',
    ).fields;
    for (const [held, shape] of [
      ['Юлия', /^[А-Я][а-я]{3}$/],
      ['山田太郎', /^\p{Script=Han}{4}$/u],
      ['\u0639\u0644\u064a', /^\p{Script=Arabic}{3}$/u],
      ['Zoé Güneş', /^[A-Z][a-z]{2} [A-Z][a-z]{4}$/],
      ['李', /^\p{Script=Han}$/u],
    ] as const) {
      const row: Record<string, unknown> = { Badge__c: held };
      expect(anonymizeSyncRow(row, badge, pseudonyms, digest), held).toBe(1);
      expect(row.Badge__c).toMatch(shape);
      expect(row.Badge__c).not.toBe(held);
    }
  });

  it('holds a value to its field without cutting a character in two', () => {
    const row: Record<string, unknown> = { Code__c: 'ab🎉' };
    anonymizeSyncRow(
      row,
      [{ name: 'Code__c', treatment: { generator: 'contractNumber' }, length: 3 }],
      pseudonyms,
      digest,
    );
    expect(row.Code__c).toMatch(/^[a-z]{2}$/);
  });

  it('redacts a long text where it stands, the row’s own values replaced by what it now holds', () => {
    const row: Record<string, unknown> = {
      LastName: 'Doe',
      Email: 'jane@acme.com',
      Description: 'Called Doe at jane@acme.com about the renewal.',
    };
    anonymizeSyncRow(row, fields, pseudonyms, digest);

    expect(row.Description).toBe(
      `Called ${String(row.LastName)} at ${String(row.Email)} about the renewal.`,
    );
  });

  it("writes another machine's address over that of a machine in a text, never a phone number", () => {
    const row: Record<string, unknown> = { Headers: 'from mail.example ([203.0.113.7])' };
    anonymizeSyncRow(row, [{ name: 'Headers', treatment: 'redact' }], pseudonyms, digest);

    expect(row.Headers).not.toContain('203.0.113.7]');
    expect(row.Headers).toMatch(
      /^from mail\.example \(\[(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}\]\)$/,
    );
  });

  it('gives each recipient of an email the pseudonym of their contact, in a text too', () => {
    const of = (address: string): unknown => pseudonyms.pseudonymize('email', address);
    const email = { generator: 'email' as const };
    const row: Record<string, unknown> = {
      ToAddress: 'Jane Doe <jane@acme.com>; bob@acme.com',
      CcAddress: 'jane@acme.com; bob@acme.com',
      TextBody: 'Forwarded by jane@acme.com.',
    };
    anonymizeSyncRow(
      row,
      [
        { name: 'ToAddress', treatment: email, length: 4000 },
        // Too short for two of them: the second goes in a shorter form, none is cut.
        { name: 'CcAddress', treatment: email, length: 56 },
        { name: 'TextBody', treatment: 'redact' },
      ],
      pseudonyms,
      digest,
    );

    expect(row).toEqual({
      ToAddress: `${of('jane@acme.com')}; ${of('bob@acme.com')}`,
      CcAddress: expect.stringMatching(
        /^user-[0-9a-f]{8}@example\.invalid; [0-9a-f]{8}@example\.invalid$/,
      ),
      TextBody: `Forwarded by ${of('jane@acme.com')}.`,
    });
  });

  it('takes the row’s own address out of a long text, each part as its field now holds it', () => {
    // Every value it anonymizes is known to the redaction, an address part
    // among them: a Frozen dataset's description kept its record's street.
    const row: Record<string, unknown> = {
      MailingStreet: '3 rue des Lilas',
      MailingCity: 'Lyon',
      MailingPostalCode: '69003',
      Description: 'She lives at 3 rue des Lilas, 69003 Lyon.',
    };
    anonymizeSyncRow(row, fields, pseudonyms, digest);

    expect(row.Description).toBe(
      `She lives at [REDACTED], ${String(row.MailingPostalCode)} [REDACTED].`,
    );
  });

  it('keeps a pseudonym within the length of the field, a name cut and an address whole', () => {
    const written = (name: string, generator: 'email' | 'lastName', length: number): unknown => {
      const row: Record<string, unknown> = { [name]: 'jo@b.example' };
      anonymizeSyncRow(row, [{ name, treatment: { generator }, length }], pseudonyms, digest);
      return row[name];
    };
    expect(String(written('LastName', 'lastName', 3))).toHaveLength(3);
    // Cut at its end, it was an address of example.in, a domain anyone may own.
    expect(written('Contact_Email__c', 'email', 24)).toMatch(/^[0-9a-f]{8}@example\.invalid$/);
    expect(written('Contact_Email__c', 'email', 28)).toMatch(/^[0-9a-f]{8}@example\.invalid$/);
    expect(written('Contact_Email__c', 'email', 21)).toMatch(/^[0-9a-z]{5}@example\.invalid$/);
    expect(written('Contact_Email__c', 'email', 12)).toBeNull();
  });

  it('makes up a value where the target requires an address its field has no room for', () => {
    const [required] = [
      {
        name: 'Code_Email__c',
        treatment: { generator: 'email' as const },
        length: 12,
        requiredAs: 'string',
      },
    ];
    const row: Record<string, unknown> = { Code_Email__c: 'jo@b.example' };
    anonymizeSyncRow(row, [required], pseudonyms, digest);
    expect(row.Code_Email__c).toMatch(/^[^@]{1,12}$/);
  });

  it('holds a long text to the field’s length at a word, where it cut the address it wrote in two', () => {
    const subject = [{ name: 'Subject', treatment: 'redact' as const, length: 40 }];
    const row: Record<string, unknown> = { Subject: `Call back ${'x'.repeat(20)} jo@ab.fr` };

    anonymizeSyncRow(row, subject, pseudonyms, digest);

    expect(row.Subject).toBe(`Call back ${'x'.repeat(20)}`);
  });

  it('takes the IBAN and the name of the row out of a short text no rule names, and leaves a code', () => {
    const texts = [
      { name: 'Reference__c', treatment: 'redact' as const, length: 255 },
      { name: 'Order_Number__c', treatment: 'redact' as const, length: 20 },
    ];
    const held = (): Record<string, unknown> => ({
      FirstName: 'Jane',
      LastName: 'Doe',
      Reference__c: 'FR76 3000 6000 0112 3456 7890 189 Jane Doe',
      Order_Number__c: '0123456789',
    });

    const row = held();
    const changed = anonymizeSyncRow(row, fields, pseudonyms, digest, texts);

    expect(row.Reference__c).toBe(`[IBAN] ${String(row.FirstName)} ${String(row.LastName)}`);
    expect(row.Order_Number__c).toBe('0123456789');
    expect(changed).toBe(3);
    // Without the short texts, the reference field went as read, IBAN and name.
    const before = held();
    anonymizeSyncRow(before, fields, pseudonyms, digest);
    expect(before.Reference__c).toBe('FR76 3000 6000 0112 3456 7890 189 Jane Doe');
  });

  it('leaves a serial number whose groups are a phone’s, by the name of its field, and reads them elsewhere', () => {
    const texts = ['Serial_Number__c', 'Subject'].map((name) => ({
      name,
      treatment: 'redact' as const,
      length: 80,
    }));
    const row: Record<string, unknown> = {
      Serial_Number__c: '0123 456 7890',
      Subject: '0123 456 7890',
    };
    expect(anonymizeSyncRow(row, fields, pseudonyms, digest, texts)).toBe(1);
    expect(row.Serial_Number__c).toBe('0123 456 7890');
    expect(row.Subject).not.toContain('0123');
  });

  it('replaces a card whose groups mix signs or that a date follows in a short text, and leaves the date', () => {
    const texts = [
      { name: 'Department', treatment: 'redact' as const, length: 80 },
      { name: 'Title', treatment: 'redact' as const, length: 128 },
    ];
    const row: Record<string, unknown> = {
      LastName: 'Doe',
      Department: '4111-1111 1111.1111',
      Title: '4111 1111 1111 1111 12/27',
    };

    const changed = anonymizeSyncRow(row, fields, pseudonyms, digest, texts);

    // Left whole before 1.91.0.
    expect(row.Department).toBe('[CARD NUMBER]');
    expect(row.Title).toBe('[CARD NUMBER] 12/27');
    expect(changed).toBe(3);
  });

  it('looks for a name of one word alone where its field says a word not known to say no name: Prenom_Patronyme__c, FirstName_Alias__c', () => {
    for (const [field, value] of [
      ['Prenom_Patronyme__c', 'Martinez'],
      ['Prenom_Patronyme__c', 'Martinez-Dean'],
      ['FirstName_Alias__c', 'Garcia'],
      ['Prenom_N__c', 'Martinez'],
      ['Vorname_N__c', 'Martinez'],
      ['FirstName_S__c', 'Martinez'],
    ]) {
      const row: Record<string, unknown> = {
        [field]: value,
        Reference__c: `Dossier ${value} - 2024`,
      };

      anonymizeSyncRow(
        row,
        [{ name: field, treatment: syncTreatmentOf('Contact', { name: field, type: 'string' }) }],
        pseudonyms,
        digest,
        [{ name: 'Reference__c', treatment: 'redact', length: 80 }],
      );

      expect(row[field], field).not.toBe(value);
      expect(row.Reference__c, `${field} ${value}`).toBe(`Dossier ${String(row[field])} - 2024`);
    }
  });

  it('looks for a name of several words alone whatever its field says: VornameName__c, Prenom_Patronyme__c', () => {
    const fieldsOf = ['VornameName__c', 'Prenom_Patronyme__c', 'Vorname_Achternaam__c'].map(
      (name) => ({ name, treatment: syncTreatmentOf('Contact', { name, type: 'string' }) }),
    );
    const row: Record<string, unknown> = {
      VornameName__c: 'Dean Martinez',
      Prenom_Patronyme__c: 'Jane Roe',
      Vorname_Achternaam__c: 'Ana Silva',
      Reference__c: 'Akte Dean Martinez - Schaden 2024',
      Label__c: 'Dossier Jane Roe',
      Title: 'File of Ana Silva',
    };

    anonymizeSyncRow(row, fieldsOf, pseudonyms, digest, [
      { name: 'Reference__c', treatment: 'redact', length: 80 },
      { name: 'Label__c', treatment: 'redact', length: 80 },
      { name: 'Title', treatment: 'redact', length: 80 },
    ]);

    expect(row.VornameName__c).not.toBe('Dean Martinez');
    expect(row.Reference__c).toBe(`Akte ${String(row.VornameName__c)} - Schaden 2024`);
    expect(row.Label__c).toBe(`Dossier ${String(row.Prenom_Patronyme__c)}`);
    expect(row.Title).toBe(`File of ${String(row.Vorname_Achternaam__c)}`);
  });

  it('looks for a whole name alone where its field says a prénom and a name: Nom_Prenom__c, Prenom_Nom__c', () => {
    const whole = ['Nom_Prenom__c', 'Prenom_Nom__c', 'NomPrenom__c', 'Vorname_Name__c'].map(
      (name) => ({ name, treatment: syncTreatmentOf('Contact', { name, type: 'string' }) }),
    );
    const row: Record<string, unknown> = {
      Nom_Prenom__c: 'Martinez Dean',
      Prenom_Nom__c: 'Dean Martinez',
      NomPrenom__c: 'MARTINEZ Dean',
      Vorname_Name__c: 'Dean Kowalski',
      Reference__c: 'Dossier Martinez Dean - sinistre 2024',
      Label__c: 'Contrat de Dean Martinez',
      Title: 'Akte Dean Kowalski, Hamburg',
    };

    anonymizeSyncRow(row, whole, pseudonyms, digest, [
      { name: 'Reference__c', treatment: 'redact', length: 80 },
      { name: 'Label__c', treatment: 'redact', length: 80 },
      { name: 'Title', treatment: 'redact', length: 80 },
    ]);

    expect(row.Nom_Prenom__c).not.toBe('Martinez Dean');
    expect(row.Reference__c).toBe(`Dossier ${String(row.Nom_Prenom__c)} - sinistre 2024`);
    expect(row.Label__c).toBe(`Contrat de ${String(row.Prenom_Nom__c)}`);
    expect(row.Title).toBe(`Akte ${String(row.Vorname_Name__c)}, Hamburg`);
  });

  it('looks for a last name alone where its field says first too: the first applicant’s last name', () => {
    const applicant = ['First_Applicant_First_Name__c', 'First_Applicant_Last_Name__c'].map(
      (name) => ({ name, treatment: syncTreatmentOf('Loan__c', { name, type: 'string' }) }),
    );
    const row: Record<string, unknown> = {
      First_Applicant_First_Name__c: 'Dean',
      First_Applicant_Last_Name__c: 'Martinez',
      Reference__c: 'Loan of Dean Martinez',
      Label__c: 'Martinez',
    };

    anonymizeSyncRow(row, applicant, pseudonyms, digest, [
      { name: 'Reference__c', treatment: 'redact', length: 80 },
      { name: 'Label__c', treatment: 'redact', length: 80 },
    ]);

    const first = String(row.First_Applicant_First_Name__c);
    const last = String(row.First_Applicant_Last_Name__c);
    expect(last).not.toBe('Martinez');
    expect(row.Reference__c).toBe(`Loan of ${first} ${last}`);
    expect(row.Label__c).toBe(last);
  });

  it('takes the first name beside the last name across one sign, and in a field that holds it alone', () => {
    const texts = ['Alias__c', 'Sort_Name__c', 'Nickname__c', 'Greeting__c', 'Title'].map(
      (name) => ({ name, treatment: 'redact' as const, length: 80 }),
    );
    const row: Record<string, unknown> = {
      FirstName: 'Dean',
      LastName: 'Martinez',
      Alias__c: 'dean.martinez',
      Sort_Name__c: 'MARTINEZ, Dean',
      Nickname__c: 'Dean',
      Greeting__c: 'Dear Dean',
      Title: 'Dean of Students',
    };

    anonymizeSyncRow(row, fields, pseudonyms, digest, texts);

    const first = String(row.FirstName);
    const last = String(row.LastName);
    expect(row.Alias__c).toBe(`${first}.${last}`);
    expect(row.Sort_Name__c).toBe(`${last}, ${first}`);
    expect(row.Nickname__c).toBe(first);
    // Beside a word that says someone it is the person's, whatever the word; in a title it stays.
    expect(row.Greeting__c).toBe(`Dear ${first}`);
    expect(row.Title).toBe('Dean of Students');
  });

  it('looks for the first name only beside the last name: a contact named Dean keeps "Dean of Students" as his title', () => {
    const texts = [
      { name: 'Title', treatment: 'redact' as const, length: 128 },
      { name: 'Reference__c', treatment: 'redact' as const, length: 80 },
    ];
    const row: Record<string, unknown> = {
      FirstName: 'Dean',
      LastName: 'Martinez',
      Title: 'Dean of Students',
      Reference__c: 'MARTINEZ Dean',
    };

    anonymizeSyncRow(row, fields, pseudonyms, digest, texts);

    expect(row.FirstName).not.toBe('Dean');
    expect(row.Title).toBe('Dean of Students');
    expect(row.Reference__c).toBe(`${String(row.LastName)} ${String(row.FirstName)}`);
  });

  it('reads a short text for the name, the email and the phone the run wrote over, never for a part of the address', () => {
    const texts = [
      { name: 'Title', treatment: 'redact' as const, length: 128 },
      { name: 'Department', treatment: 'redact' as const, length: 80 },
      { name: 'Reference__c', treatment: 'redact' as const, length: 80 },
    ];
    const row: Record<string, unknown> = {
      FirstName: 'Jane',
      LastName: 'Doe',
      Email: 'jane@acme.com',
      MailingCity: 'Nice',
      MailingPostalCode: '75012',
      Title: 'Head of sales, nice to meet',
      Department: 'Office 75012',
      Reference__c: 'Jane Doe, jane@acme.com',
    };

    anonymizeSyncRow(row, fields, pseudonyms, digest, texts);

    // The city was emptied and the postal code generalized: neither is looked for.
    expect(row.MailingCity).toBeNull();
    expect(row.MailingPostalCode).not.toBe('75012');
    expect(row.Title).toBe('Head of sales, nice to meet');
    expect(row.Department).toBe('Office 75012');
    expect(row.Reference__c).toBe(
      `${String(row.FirstName)} ${String(row.LastName)}, ${String(row.Email)}`,
    );
  });

  it('leaves a short text as read where it holds the placeholder the row holds for a name: Unknown, N/A, Inconnu, Non renseigné, [not provided]', () => {
    const texts = [
      { name: 'Department', treatment: 'redact' as const, length: 80 },
      { name: 'Title', treatment: 'redact' as const, length: 128 },
    ];
    for (const placeholder of [
      'Unknown',
      'N/A',
      'Inconnu',
      'Non renseigné',
      'NC.',
      '[not provided]',
      '[[Unknown]]',
    ]) {
      const row: Record<string, unknown> = {
        LastName: placeholder,
        Department: placeholder,
        Title: placeholder.toLowerCase(),
      };

      anonymizeSyncRow(row, fields, pseudonyms, digest, texts);

      // The name itself takes a pseudonym; the department keeps its placeholder.
      expect(row.LastName).not.toBe(placeholder);
      expect(row.Department, placeholder).toBe(placeholder);
      expect(row.Title, placeholder).toBe(placeholder.toLowerCase());
    }
  });
});

describe('a person’s number held as a number', () => {
  /** An object the target describes with `fields` beside a key. */
  const targetOf = (fields: readonly NumberField[]) =>
    targetWriteFieldsOf({
      name: 'Patient__c',
      fields: [
        { name: 'Ext_Id__c', type: 'string', createable: true, externalId: true, length: 40 },
        { name: 'Notes__c', type: 'textarea', createable: true, length: 255 },
        ...fields,
      ],
    });
  const config = contactConfig({ objectApiName: 'Patient__c', externalIdField: 'Ext_Id__c' });
  const begin = () =>
    SyncRunAnonymizer.begin(
      {
        mode: 'everything',
        salt: async () => ({ salt: SALT, source: 'environment' as const }),
      },
      ['Patient__c'],
    );

  it('is replaced by one made up, the same from one run to the next, and named, and what counts or costs goes as read', async () => {
    const target = targetOf([...PERSONAL_NUMBERS, ...LOOK_ALIKES, ...COMPUTED_NUMBERS]);
    const read = (): Record<string, unknown> => ({
      Ext_Id__c: 'P-1',
      ...rowOf([...PERSONAL_NUMBERS, ...LOOK_ALIKES]),
    });
    const [first, second] = [read(), read()];
    const run = await begin();
    run.anonymize(config, target, 'Ext_Id__c', [first]);
    (await begin()).anonymize(config, target, 'Ext_Id__c', [second]);

    for (const { name, value } of PERSONAL_NUMBERS) {
      expect(typeof first[name], name).toBe('number');
      expect(first[name], name).not.toBe(value);
    }
    for (const { name } of PHONE_NUMBERS) expect(isFictional(first[name]), name).toBe(true);
    expect(first).toMatchObject(rowOf(LOOK_ALIKES));
    expect(second).toEqual(first);
    expect(new Set(run.report(true).fields['Patient__c'])).toEqual(
      new Set(['Notes__c', ...PERSONAL_NUMBERS.map((field) => field.name)]),
    );
  });

  it('is left as read where the write matches on it, and named, and no other row’s in a field held unique', async () => {
    const mobile = numberField('Mobile__c', 0, { externalId: true, unique: true });
    const matched = syncAnonymizedFieldsOf(config, targetOf([mobile]), new Map(), 'Mobile__c');
    expect(matched.matchedAsRead).toEqual(['Mobile__c']);
    expect(matched.fields.map((field) => field.name)).toEqual(['Notes__c']);

    const target = targetOf([numberField('Mobile__c', 0, { unique: true, nillable: false })]);
    const rows = Array.from({ length: 1000 }, (_, at): Record<string, unknown> => ({
      Mobile__c: 33_612_345_000 + at,
    }));
    (await begin()).anonymize(config, target, 'Ext_Id__c', rows);
    expect(new Set(rows.map((row) => row.Mobile__c)).size).toBe(1000);
    expect(rows.every((row) => isFictional(row.Mobile__c))).toBe(true);
  });

  it('is replaced in the texts of its row, and emptied where the value is no number', async () => {
    const target = targetOf([numberField('Mobile__c', 0)]);
    const rows: Record<string, unknown>[] = [
      { Mobile__c: 33_612_345_678, Notes__c: 'Call 33612345678 on Monday' },
      { Mobile__c: '06 12 34 56 78' },
    ];
    (await begin()).anonymize(config, target, 'Ext_Id__c', rows);
    // The plus tells a text's reader that no country gives it.
    expect(rows[0].Notes__c).toBe(`Call +${String(rows[0].Mobile__c)} on Monday`);
    expect(rows[1].Mobile__c).toBeNull();
  });
});

describe('SyncRunAnonymizer', () => {
  const rows = (): Record<string, unknown>[] => [
    { LastName: 'Doe', Email: 'jane@acme.com', Badge__c: 'B-1234' },
  ];

  it('gives the same pseudonyms from one run to the next with the salt kept', async () => {
    const deps = {
      mode: 'everything' as const,
      salt: async () => ({ salt: SALT, source: 'secretStorage' as const }),
    };
    const first = rows();
    const second = rows();
    (await SyncRunAnonymizer.begin(deps, ['Contact'])).anonymize(
      contactConfig(),
      CONTACT,
      'Ext_Email__c',
      first,
    );
    (await SyncRunAnonymizer.begin(deps, ['Contact'])).anonymize(
      contactConfig(),
      CONTACT,
      'Ext_Email__c',
      second,
    );

    expect(first).toEqual(second);
    expect(first[0].LastName).not.toBe('Doe');
  });

  it.each([200, 2000])(
    'writes no value twice over %s rows in a field the target holds unique, and the same for a row in the next run',
    async (count) => {
      const target = targetWriteFieldsOf({
        name: 'Contact',
        fields: [
          { name: 'Ext_Id__c', type: 'string', createable: true, externalId: true, length: 40 },
          { name: 'Locker__c', type: 'string', createable: true, unique: true, length: 4 },
          {
            name: 'Payroll__c',
            type: 'double',
            createable: true,
            unique: true,
            nillable: false,
            precision: 10,
            scale: 0,
          },
        ],
      });
      const deps = {
        mode: 'everything' as const,
        salt: async () => ({ salt: SALT, source: 'environment' as const }),
        readClassification: async (): Promise<OrgClassificationRead> => ({
          objects: new Map([
            [
              'Contact',
              {
                fields: new Map(
                  ['Locker__c', 'Payroll__c'].map((name) => [
                    name.toLowerCase(),
                    {
                      name,
                      classification: { complianceGroups: [], classification: 'PII' as const },
                    },
                  ]),
                ),
              },
            ],
          ]),
          requests: 1,
        }),
      };
      const run = async (): Promise<Array<Record<string, unknown>>> => {
        const rows = Array.from({ length: count }, (_, n) => ({
          Ext_Id__c: `E${n}`,
          Locker__c: String(n).padStart(4, '0'),
          Payroll__c: 20_000 + n,
        }));
        const anonymizer = await SyncRunAnonymizer.begin(deps, ['Contact']);
        anonymizer.anonymize(
          contactConfig({ externalIdField: 'Ext_Id__c' }),
          target,
          'Ext_Id__c',
          rows,
        );
        return rows;
      };

      const rows = await run();

      for (const field of ['Locker__c', 'Payroll__c']) {
        expect(new Set(rows.map((row) => row[field])).size, field).toBe(count);
      }
      expect(rows.every((row, n) => row.Locker__c !== String(n).padStart(4, '0'))).toBe(true);
      expect(rows.every((row, n) => row.Payroll__c !== 20_000 + n && row.Payroll__c !== 0)).toBe(
        true,
      );
      expect(await run()).toEqual(rows);
    },
  );

  it('names the objects no row of which reached it, rather than saying they hold no personal field', async () => {
    const run = await SyncRunAnonymizer.begin(
      { mode: 'everything', salt: async () => ({ salt: SALT, source: 'environment' }) },
      ['Contact', 'Account', 'Contact'],
    );
    run.anonymize(contactConfig(), CONTACT, 'Ext_Email__c', rows());

    const report = run.report(true);
    expect(Object.keys(report.fields)).toEqual(['Contact']);
    expect(report.noRows).toEqual(['Account']);
  });

  it('says no object without a row when every one had rows', async () => {
    const run = await SyncRunAnonymizer.begin(
      { mode: 'everything', salt: async () => ({ salt: SALT, source: 'environment' }) },
      ['Contact'],
    );
    run.anonymize(contactConfig(), CONTACT, 'Ext_Email__c', rows());

    expect(run.report(true).noRows).toBeUndefined();
  });

  it('exposes the fingerprint of its salt and where it came from, never the salt', async () => {
    const run = await SyncRunAnonymizer.begin(
      { mode: 'everything', salt: async () => ({ salt: SALT, source: 'file' }) },
      ['Contact'],
    );

    expect(run.saltFingerprint).toBe(fingerprintOf(SALT));
    expect(run.saltSource).toBe('file');
  });

  it('draws a salt of its own when none is kept, and says so', async () => {
    const run = await SyncRunAnonymizer.begin({ mode: 'everything', salt: async () => undefined }, [
      'Contact',
    ]);
    run.anonymize(contactConfig(), CONTACT, 'Ext_Email__c', rows());

    expect(run.report(true).saltSource).toBe('run');
    expect(run.report(true).saltFingerprint).not.toBe(fingerprintOf(SALT));
  });

  it('anonymizes the fields the source classifies on an object whose answer is not whole', async () => {
    const { objects } = classificationRead();
    // Account says its own fields, and not those a person account takes from its contact.
    const own = objects.get('Contact')?.fields ?? new Map();
    const run = await SyncRunAnonymizer.begin(
      {
        mode: 'everything',
        salt: async () => ({ salt: SALT, source: 'file' }),
        readClassification: async () => ({
          objects: new Map([['Contact', { fields: own, refused: 'INSUFFICIENT_ACCESS' }]]),
          requests: 1,
        }),
      },
      ['Contact'],
    );
    const written = rows();
    run.anonymize(contactConfig(), CONTACT, 'Ext_Email__c', written);

    expect(written[0].Badge__c).not.toBe('B-1234');
  });

  it('anonymizes the fields the source classifies, and names the objects whose classification was not read', async () => {
    const readClassification = vi.fn(async () => classificationRead());
    const run = await SyncRunAnonymizer.begin(
      {
        mode: 'everything',
        salt: async () => ({ salt: SALT, source: 'file' }),
        readClassification,
      },
      ['Contact', 'Lead', 'Contact'],
    );
    const written = rows();
    run.anonymize(contactConfig(), CONTACT, 'Ext_Email__c', written);
    run.anonymize(
      contactConfig({ objectApiName: 'Lead', externalIdField: undefined }),
      CONTACT,
      'Id',
      [],
    );

    expect(readClassification).toHaveBeenCalledOnce();
    expect(readClassification).toHaveBeenCalledWith(['Contact', 'Lead']);
    expect(written[0].Badge__c).not.toBe('B-1234');
    expect(run.report(true)).toEqual({
      fields: {
        Contact: [
          'Badge__c',
          'Birthdate',
          'Description',
          'Email',
          'FirstName',
          'LastName',
          'MailingCity',
          'MailingCountry',
          'MailingPostalCode',
          'MailingStreet',
          'Phone',
        ],
        // Matched by Id, its email of the External ID is anonymized too.
        Lead: [
          'Birthdate',
          'Description',
          'Email',
          'Ext_Email__c',
          'FirstName',
          'LastName',
          'MailingCity',
          'MailingCountry',
          'MailingPostalCode',
          'MailingStreet',
          'Phone',
        ],
      },
      matchedAsRead: { Contact: 'Ext_Email__c' },
      // The short texts no rule names: Lead's classification was not read.
      shortTexts: { Contact: ['Title'], Lead: ['Badge__c', 'Title'] },
      values: 3,
      saltFingerprint: fingerprintOf(SALT),
      saltSource: 'file',
      classificationUnread: ['Lead'],
      classificationAnswers: { Lead: 'INSUFFICIENT_ACCESS' },
    });
    expect(run.report(false).values).toBeUndefined();
  });

  describe('told before its first write', () => {
    const unique = (name: string) => ({
      name,
      type: 'string',
      createable: true,
      length: 20,
      unique: true,
    });
    const target = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        unique('Customer_SSN__c'),
        unique('Passport_Number__c'),
        unique('Colour__c'),
        { name: 'LastName', type: 'string', createable: true, length: 80 },
      ],
    });
    const ofTarget = async (name: string) =>
      name === 'Gone__c' ? Promise.reject(new Error('NOT_FOUND')) : target;
    const ALL = ['LastName', 'customer_ssn__c', 'Passport_Number__c', 'Colour__c'];
    const begun = (classified?: string) =>
      SyncRunAnonymizer.begin(
        {
          mode: 'everything',
          salt: async () => ({ salt: SALT, source: 'file' }),
          readClassification: async () => ({
            requests: 1,
            objects: new Map([
              [
                'Contact',
                {
                  fields: new Map(
                    classified === undefined
                      ? []
                      : [
                          [
                            classified.toLowerCase(),
                            {
                              name: classified,
                              classification: {
                                complianceGroups: ['GDPR'],
                                classification: 'PII' as const,
                              },
                            },
                          ],
                        ],
                  ),
                },
              ],
            ]),
          }),
        },
        ['Contact'],
      );
    /** What a run says of the unique fields it writes as read, and what it asked the source of. */
    const told = async (
      over: Partial<SyncObjectConfig> = {},
      source: readonly string[] | undefined = ALL,
      classified?: string,
    ): Promise<{ unique: unknown; asked: number }> => {
      const sourceFields = vi.fn(async () => source);
      const run = await begun(classified);
      const keys = await run.keysToLeave([contactConfig(over)], ofTarget, sourceFields);
      return { unique: keys.unique, asked: sourceFields.mock.calls.length };
    };

    it('names the personal fields the target holds unique, and no other', async () => {
      expect(await told()).toEqual({
        unique: { Contact: ['Customer_SSN__c', 'Passport_Number__c'] },
        asked: 1,
      });
    });

    it('leaves out a field the source classifies: the run anonymizes it, unique or not', async () => {
      expect(await told({}, ALL, 'Customer_SSN__c')).toEqual({
        unique: { Contact: ['Passport_Number__c'] },
        asked: 1,
      });
    });

    it('leaves out a field the run writes nothing in: the source lacks it, or the configuration leaves it out', async () => {
      expect((await told({}, ['LastName', 'Passport_Number__c'])).unique).toEqual({
        Contact: ['Passport_Number__c'],
      });
      expect((await told({ excludedFields: ['Passport_Number__c'] })).unique).toEqual({
        Contact: ['Customer_SSN__c'],
      });
      expect(
        (await told({ query: 'SELECT LastName, Customer_SSN__c FROM Contact' })).unique,
      ).toEqual({ Contact: ['Customer_SSN__c'] });
    });

    it('names them still when the source does not say which fields it holds', async () => {
      const run = await begun();
      const keys = await run.keysToLeave([contactConfig()], ofTarget, async () => undefined);
      expect(keys.unique).toEqual({ Contact: ['Customer_SSN__c', 'Passport_Number__c'] });
    });

    it('says nothing of an object the run deletes, nor of one the target does not describe', async () => {
      expect(await told({ operation: 'delete' })).toEqual({ unique: {}, asked: 0 });
      expect(await told({ objectApiName: 'Gone__c' })).toEqual({ unique: {}, asked: 0 });
    });
  });

  it('names no unique field its rows do not hold: the configuration left it out, or the source has none', async () => {
    const target = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        { name: 'Customer_SSN__c', type: 'string', createable: true, length: 11, unique: true },
        { name: 'NIR__c', type: 'string', createable: true, length: 15, unique: true },
        { name: 'LastName', type: 'string', createable: true, length: 80 },
      ],
    });
    const run = await SyncRunAnonymizer.begin(
      { mode: 'everything', salt: async () => ({ salt: SALT, source: 'file' }) },
      ['Contact'],
    );
    // The first page's rows hold neither, and the next one's hold one.
    run.anonymize(contactConfig(), target, 'Id', [{ LastName: 'X' }]);
    expect(run.report(false)).not.toHaveProperty('keysAsRead');
    run.anonymize(contactConfig(), target, 'Id', [{ LastName: 'Y', NIR__c: null }]);

    expect(run.report(false).keysAsRead).toEqual({ Contact: ['NIR__c'] });
  });

  it('reports by object the unique fields it wrote as read, beside the match fields', async () => {
    const target = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        { name: 'Customer_SSN__c', type: 'string', createable: true, length: 11, unique: true },
        { name: 'Ext_Email__c', type: 'email', createable: true, length: 80 },
        { name: 'LastName', type: 'string', createable: true, length: 80 },
      ],
    });
    const run = await SyncRunAnonymizer.begin(
      { mode: 'everything', salt: async () => ({ salt: SALT, source: 'file' }) },
      ['Contact'],
    );
    const written = [{ Customer_SSN__c: '123-45-6789', Ext_Email__c: 'a@b.test', LastName: 'X' }];
    run.anonymize(contactConfig(), target, 'Ext_Email__c', written);

    expect(written[0].Customer_SSN__c).toBe('123-45-6789');
    expect(run.report(false)).toMatchObject({
      fields: { Contact: ['LastName'] },
      matchedAsRead: { Contact: 'Ext_Email__c' },
      keysAsRead: { Contact: ['Customer_SSN__c'] },
    });
  });

  it('names the External IDs it writes over, which a later write may look for by the value of the source', async () => {
    const externalId = { createable: true, externalId: true, idLookup: true };
    const target = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        { name: 'Ext_Email__c', type: 'email', length: 80, ...externalId },
        { name: 'Spouse_Name__c', type: 'string', length: 80, ...externalId },
        { name: 'Personal_Website__c', type: 'url', length: 255, ...externalId },
        { name: 'Customer_SSN__c', type: 'string', length: 11, unique: true, ...externalId },
        // Matched on by any upsert, though no External ID.
        { name: 'Email', type: 'email', length: 80, createable: true, idLookup: true },
      ],
    });
    const run = await SyncRunAnonymizer.begin(
      { mode: 'everything', salt: async () => ({ salt: SALT, source: 'file' }) },
      ['Contact'],
    );
    const written = [
      {
        Ext_Email__c: 'a@b.test',
        Spouse_Name__c: 'Jane Doe',
        Personal_Website__c: 'https://jane.example',
        Customer_SSN__c: '123-45-6789',
        Email: 'jane@acme.example',
      },
    ];
    run.anonymize(contactConfig(), target, 'Ext_Email__c', written);

    expect(written[0].Spouse_Name__c).not.toBe('Jane Doe');
    expect(written[0].Personal_Website__c).toBeNull();
    const report = run.report(false);
    expect(report).toMatchObject({
      fields: { Contact: ['Email', 'Personal_Website__c', 'Spouse_Name__c'] },
      externalIds: { Contact: ['Personal_Website__c', 'Spouse_Name__c'] },
      keysAsRead: { Contact: ['Customer_SSN__c'] },
    });
    expect(syncAnonymizationLines(report)).toContain(
      '  Contact.Personal_Website__c, Contact.Spouse_Name__c: External ID(s) anonymized with the ' +
        'others, which the target does not hold unique: a later write that matches on one finds ' +
        "no record by the source's value",
    );
  });

  it('reports by object the short texts it read, and counts the values it replaced in them', async () => {
    const target = targetWriteFieldsOf({
      name: 'Contact',
      fields: [
        { name: 'Ext_Email__c', type: 'email', createable: true, length: 80 },
        { name: 'Reference__c', type: 'string', createable: true, length: 255 },
        { name: 'Title', type: 'string', createable: true, length: 128 },
      ],
    });
    const run = await SyncRunAnonymizer.begin(
      { mode: 'everything', salt: async () => ({ salt: SALT, source: 'file' }) },
      ['Contact'],
    );
    const written = [
      { Ext_Email__c: 'a@b.test', Reference__c: 'IBAN FR7630006000011234567890189', Title: 'CFO' },
    ];
    run.anonymize(contactConfig(), target, 'Ext_Email__c', written);

    expect(written[0].Reference__c).toBe('IBAN [IBAN]');
    expect(written[0].Title).toBe('CFO');
    const report = run.report(true);
    expect(report).toMatchObject({
      shortTexts: { Contact: ['Reference__c', 'Title'] },
      values: 1,
    });
    expect(report.fields).toEqual({});
    expect(syncAnonymizationLines(report)).toContain(
      '  2 short text(s) of 1 object(s) no rule names, read for an address, an IBAN, a card or ' +
        'a social security number whose check holds, a phone number after its country code, in a ' +
        "country's groups or after a word such as Tel, and the " +
        "row's name, email or phone, each replaced where it stands, a first or a middle name " +
        'beside another of its names, alone in the field, or with a capital where it is no common ' +
        'word; any other code or number, and a name the row does ' +
        'not hold, stay as read (--json names each)',
    );
  });

  it('refuses an object the target would not describe: which of its fields are personal cannot be told', async () => {
    const run = await SyncRunAnonymizer.begin(undefined, ['Contact']);
    expect(() => run.anonymize(contactConfig(), null, 'Id', rows())).toThrow(
      /did not describe its fields.*Nothing of it was written/,
    );
  });
});

describe('syncAnonymizationLines', () => {
  it('names every field of a key of fields written as read, and reads a report kept with one', () => {
    const lines = syncAnonymizationLines({
      fields: { Contact: ['Phone'] },
      matchedAsRead: { Contact: ['LastName', 'Email'], Lead: 'Ext_Email__c' },
      saltFingerprint: 'a1b2c3d4e5f6',
      saltSource: 'file',
    });

    expect(lines).toContain(
      "  Contact.LastName, Contact.Email: personal, written as read: the write matches the target's records on them",
    );
    expect(lines).toContain(
      "  Lead.Ext_Email__c: personal, written as read: the write matches the target's records on it",
    );
  });

  it('names each picklist the target requires that it emptied, with the value given and how many records', () => {
    const lines = syncAnonymizationLines({
      fields: { Contact: ['Gender__c'] },
      picklistValuesChanged: [
        {
          objectApiName: 'Contact',
          field: 'Gender__c',
          reason: 'anonymized',
          values: [],
          rows: 12,
          replacedBy: 'Not said',
          replacement: 'first',
          firstOf: 'record-type',
        },
      ],
      saltFingerprint: 'a1b2c3d4e5f6',
      saltSource: 'file',
    });

    expect(lines).toContain(
      '  Contact.Gender__c on 12 rows: emptied by the anonymization, replaced by "Not said", the ' +
        'first value its record type takes: the field is required and has no default there',
    );
  });

  it('names each unique field written as read, as a key a write may match on', () => {
    const lines = syncAnonymizationLines({
      fields: { Contact: ['Phone'] },
      keysAsRead: { Contact: ['Customer_SSN__c', 'NIR__c'], Lead: ['Badge_Number__c'] },
      saltFingerprint: 'a1b2c3d4e5f6',
      saltSource: 'file',
    });

    expect(lines).toContain(
      '  Contact.Customer_SSN__c, Contact.NIR__c: personal, written as read: the target holds ' +
        'them unique, keys a write may match on',
    );
    expect(lines).toContain(
      '  Lead.Badge_Number__c: personal, written as read: the target holds it unique, a key a ' +
        'write may match on',
    );
  });

  it('says the fields per object, the salt and the match field written as read, and no value', () => {
    const lines = syncAnonymizationLines({
      fields: { Contact: ['Email', 'LastName'], Lead: ['Company'] },
      matchedAsRead: { Contact: 'Ext_Email__c' },
      values: 12,
      saltFingerprint: 'a1b2c3d4e5f6',
      saltSource: 'run',
      classificationUnread: ['Lead'],
      classificationAnswers: { Lead: 'QUERY_TIMEOUT' },
    });

    expect(lines).toEqual([
      'anonymize: 3 personal field(s) of 2 object(s) anonymized before the write: Contact 2, ' +
        'Lead 1; 12 value(s) replaced (--json names each)',
      '  pseudonyms keyed by the salt a1b2c3d4e5f6 (none kept: drawn for this run alone, the ' +
        'next run gives the same values other pseudonyms)',
      "  Contact.Ext_Email__c: personal, written as read: the write matches the target's records on it",
      '  classification not read for Lead (QUERY_TIMEOUT): a field the source org alone ' +
        'classifies as personal in Setup is written as the source holds it. Give the user the ' +
        'source is read as the permission View Setup and Configuration to have it anonymized',
    ]);
  });

  it('says it recognized no personal field, never that none holds personal data', () => {
    const [line] = syncAnonymizationLines({
      fields: {},
      noRows: [],
      values: 0,
      saltFingerprint: 'a1b2c3d4e5f6',
      saltSource: 'environment',
    });

    expect(line).toBe('anonymize: SandForge recognized no personal field in the objects it writes');
  });

  it('says nothing was anonymized, never that no field holds personal data, when no object had a row to write', () => {
    const lines = syncAnonymizationLines({
      fields: {},
      noRows: ['Contact', 'Lead'],
      values: 0,
      saltFingerprint: 'a1b2c3d4e5f6',
      saltSource: 'environment',
    });

    expect(lines[0]).toBe(
      'anonymize: no row of Contact, Lead to write: none of their fields was looked at, ' +
        'nothing anonymized',
    );
    expect(lines.join('\n')).not.toMatch(/holds personal data/);
  });

  it('names beside the fields anonymized the objects that had no row to write', () => {
    const lines = syncAnonymizationLines({
      fields: { Contact: ['LastName'] },
      noRows: ['Lead'],
      saltFingerprint: 'a1b2c3d4e5f6',
      saltSource: 'environment',
    });

    expect(lines).toContain('  no row of Lead to write: none of its fields was looked at');
  });
});

describe('shortTextsReadOf', () => {
  it('names per object the short texts a run read, none of them a field it anonymized', () => {
    expect(
      shortTextsReadOf({
        fields: { Contact: ['Email', 'LastName'] },
        shortTexts: { Contact: ['LastName', 'Reference__c', 'Title'], Lead: ['Title'] },
      }),
    ).toEqual({ Contact: ['Reference__c', 'Title'], Lead: ['Title'] });
    // A report kept before short texts were read, or of a run that read none.
    expect(shortTextsReadOf({ fields: { Contact: ['Email'] } })).toBeUndefined();
    expect(shortTextsReadOf(undefined)).toBeUndefined();
    // A history entry kept by hand, read as far as it reads.
    expect(shortTextsReadOf({ shortTexts: { Contact: ['Title', 3], Lead: 'Title' } })).toEqual({
      Contact: ['Title'],
    });
  });
});

describe('withShortTextsApart', () => {
  /** An object of a verification's comparison, as the verifier answers it. */
  const compared = (anonymized?: string[]) => ({
    objectApiName: 'Contact',
    compared: 3,
    sourceChanged: 0,
    targetChanged: 0,
    notInSource: 0,
    fields: [],
    ...(anonymized ? { anonymized } : {}),
  });

  it('says the short texts the comparison left out apart from the fields the run anonymized', () => {
    // Left out together, they were said together: "4 field(s) the run
    // anonymized" for two pseudonyms and two titles written as read.
    const apart = withShortTextsApart(
      { rewritten: [compared(['Email', 'LastName', 'Reference__c', 'Title'])] },
      { Contact: ['Reference__c', 'Title'] },
    );

    expect(apart.rewritten).toEqual([
      { ...compared(['Email', 'LastName']), shortTexts: ['Reference__c', 'Title'] },
    ]);
  });

  it('leaves no anonymized fields where the run read short texts alone, and changes nothing without them', () => {
    expect(
      withShortTextsApart({ rewritten: [compared(['Title'])] }, { Contact: ['Title'] }).rewritten,
    ).toEqual([{ ...compared(), shortTexts: ['Title'] }]);
    const verification = { rewritten: [compared(['Email'])] };
    expect(withShortTextsApart(verification, undefined)).toBe(verification);
    // A short text the comparison did not leave out is not said left out.
    expect(
      withShortTextsApart({ rewritten: [compared(['Email'])] }, { Contact: ['Title'] }).rewritten,
    ).toEqual([compared(['Email'])]);
  });
});

describe('the Name of an object whose own fields say its records are people', () => {
  const targetOf = (name: string, unique = false) =>
    targetWriteFieldsOf({
      name,
      fields: [
        { name: 'Name', type: 'string', length: 80, createable: true, nillable: false, unique },
        { name: 'DOB__c', type: 'date', createable: true, nillable: true },
      ],
    });
  const configOf = (objectApiName: string) => contactConfig({ objectApiName });

  it('is named by the run, and not the one of an object that is no one, nor one the target holds unique', async () => {
    const run = await SyncRunAnonymizer.begin({ mode: 'everything' }, [
      'Patient__c',
      'Pet__c',
      'Student__c',
    ]);
    const row = () => ({ Name: 'Marie Durand', DOB__c: '1984-02-09' });
    run.anonymize(configOf('Patient__c'), targetOf('Patient__c'), 'Id', [row()]);
    run.anonymize(configOf('Pet__c'), targetOf('Pet__c'), 'Id', [row()]);
    run.anonymize(configOf('Student__c'), targetOf('Student__c', true), 'Id', [row()]);

    const report = run.report(true);
    expect(report.personObjects).toEqual(['Patient__c']);
    expect(report.keysAsRead).toEqual({ Student__c: ['Name'] });
    expect(syncAnonymizationLines(report)).toContain(
      "  replaced as a person's name: Patient__c.Name, since the object has a first or last name, a " +
        'birthdate or a personal email or phone, so its records are treated as people; a number ' +
        'typed there is replaced too',
    );
  });
});
