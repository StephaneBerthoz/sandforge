import { describe, expect, it } from 'vitest';

import type { DescribedField } from './DataQualityScanner.js';
import {
  everyPersonalField,
  everythingEmpties,
  everythingFieldNames,
  everythingKindOf as kindBeside,
  fieldsBeside,
  fieldsBesideInRecords,
  isAddressPartNamed,
  isOnlyACount,
  isPersonalNumber,
  NAMED_BY_A_RULE,
  namesSomeoneWhole,
  personalFieldsOfMode,
  READ_ALONE,
  shortTextsOf,
  type EverythingCandidate,
  type ShortTextCandidate,
} from './everyPersonalField.js';
import { suggestMaskingRule } from './maskingSuggestion.js';
import { detectPersonalData, type PersonalDataField } from './personalDataFields.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import {
  COMPUTED_NUMBERS,
  IDENTITY_NUMBERS,
  LOOK_ALIKES,
  PERSONAL_NUMBERS,
  PHONE_NUMBERS,
  numberField,
  type NumberField,
} from '../../test/numberFields.js';

/** A field people write, as a describe gives it. */
function field(name: string, type: string, extra: Partial<DescribedField> = {}): DescribedField {
  return {
    name,
    label: name,
    type,
    createable: true,
    updateable: true,
    nillable: true,
    ...extra,
  };
}

/** What the mode says of a field with nothing beside it that says more. */
const everythingKindOf = (object: string, read: EverythingCandidate) =>
  kindBeside(object, read, READ_ALONE);

const CONTACT: DescribedField[] = [
  field('Id', 'id', { createable: false, updateable: false }),
  field('AccountId', 'reference'),
  field('FirstName', 'string'),
  field('LastName', 'string', { nillable: false }),
  field('Name', 'string', { createable: false, updateable: false }),
  field('Email', 'email'),
  field('Phone', 'phone'),
  field('MailingStreet', 'textarea', { compoundFieldName: 'MailingAddress' }),
  field('MailingCity', 'string', { compoundFieldName: 'MailingAddress' }),
  field('MailingPostalCode', 'string', { compoundFieldName: 'MailingAddress' }),
  field('MailingCountry', 'string', { compoundFieldName: 'MailingAddress' }),
  field('MailingLatitude', 'double', { compoundFieldName: 'MailingAddress' }),
  field('MailingGeocodeAccuracy', 'picklist', { compoundFieldName: 'MailingAddress' }),
  field('Birthdate', 'date'),
  field('Description', 'textarea'),
  field('Reference__c', 'string'),
  field('HasOptedOutOfEmail', 'boolean'),
  field('Amount__c', 'currency'),
  field('Score__c', 'double', { calculated: true, updateable: false, createable: false }),
  field('CreatedDate', 'datetime', { createable: false, updateable: false }),
];

describe('everythingKindOf', () => {
  it('names the parts of a person name, the company of an account and of a lead', () => {
    expect(everythingKindOf('Contact', field('FirstName', 'string'))).toBe('person_name');
    expect(everythingKindOf('Lead', field('LastName', 'string'))).toBe('person_name');
    expect(everythingKindOf('Case', field('SuppliedName', 'string'))).toBe('person_name');
    expect(everythingKindOf('X__c', field('Maiden_Name__c', 'string'))).toBe('person_name');
    // The sender of an email message, beside the address it was sent from.
    expect(everythingKindOf('EmailMessage', field('FromName', 'string'))).toBe('person_name');
    expect(everythingKindOf('Account', field('Name', 'string'))).toBe('company_name');
    expect(everythingKindOf('Lead', field('Company', 'string'))).toBe('company_name');
    expect(everythingKindOf('Project__c', field('Name', 'string'))).toBeUndefined();
  });

  it('names a number of a person by the words of its field, and no count, amount or reference', () => {
    const kinds = (fields: readonly NumberField[]) =>
      Object.fromEntries(fields.map((each) => [each.name, everythingKindOf('Contact', each)]));

    expect(new Set(Object.values(kinds(PHONE_NUMBERS)))).toEqual(new Set(['phone_number']));
    expect(kinds(IDENTITY_NUMBERS)).toEqual({
      NIR__c: 'identity_number',
      Numero_Securite_Sociale__c: 'identity_number',
      Passport_Number__c: 'identity_number',
      National_Id__c: 'identity_number',
      Card_Number__c: 'account_number',
      Compte_Bancaire__c: 'account_number',
      Plan_Member_SSN__c: 'identity_number',
      Data_Subject_SSN__c: 'identity_number',
      Plan_Holder_Passport__c: 'identity_number',
      Expense_Card_Number__c: 'account_number',
      CPF__c: 'identity_number',
      Steuernummer__c: 'identity_number',
    });
    for (const [name, kind] of Object.entries(kinds([...LOOK_ALIKES, ...COMPUTED_NUMBERS]))) {
      expect(kind, name).toBeUndefined();
    }
    expect(isPersonalNumber('phone_number')).toBe(true);
    expect(isPersonalNumber('birthdate')).toBe(false);
    expect(isPersonalNumber(undefined)).toBe(false);
  });

  it('tells what the detector took for a phone from a count of them, and leaves a score of health named', () => {
    expect(isOnlyACount('phone', field('Phone_Count__c', 'double'))).toBe(true);
    expect(isOnlyACount('passport', field('Passport_Fee__c', 'currency'))).toBe(true);
    expect(isOnlyACount('phone', field('Phone_Count__c', 'string'))).toBe(false);
    expect(isOnlyACount('health', field('Health_Score__c', 'double'))).toBe(false);
    expect(isOnlyACount('disability', field('Disability_Rate__c', 'percent'))).toBe(false);
    expect(isOnlyACount(undefined, field('Phone_Count__c', 'double'))).toBe(false);
    // Whose phone it is, or a field of no room for one: nothing says a count.
    expect(isOnlyACount('phone', field('After_Hours_Phone__c', 'double'))).toBe(false);
    expect(isOnlyACount('ssn', field('Plan_Member_SSN__c', 'double'))).toBe(false);
    expect(isOnlyACount('phone', field('Phone_Level__c', 'double'))).toBe(false);
  });

  it('names the recipients of an email for the addresses they are, never a long text', () => {
    for (const name of ['ToAddress', 'CcAddress', 'BccAddress']) {
      expect(everythingKindOf('EmailMessage', field(name, 'textarea')), name).toBe('email');
    }
    expect(everythingKindOf('EmailMessage', field('TextBody', 'textarea'))).toBe('free_text');
    // A long text people write in, whatever its name: words beside the addresses.
    expect(everythingKindOf('Case', field('Email_Notes__c', 'textarea'))).toBe('free_text');
  });

  it("names the names a quote and a delivery are for, a person's or a company's, and leaves the quote's own", () => {
    for (const name of ['QuoteToName', 'BillingName', 'ShippingName', 'AdditionalName']) {
      expect(everythingKindOf('Quote', field(name, 'string')), name).toBe('person_name');
    }
    expect(everythingKindOf('OrderDeliveryGroup', field('DeliverToName', 'string'))).toBe(
      'person_name',
    );
    expect(everythingKindOf('Quote', field('Name', 'string', { nillable: false }))).toBeUndefined();
  });

  it("names a person's name by the words of a custom field, on a text alone, and leaves a product's", () => {
    for (const name of ['Full_Name__c', 'Spouse_Name__c', 'Nom_du_client__c', 'Kundenname__c']) {
      expect(everythingKindOf('Contact', field(name, 'string')), name).toBe('person_name');
      // A flag, a choice or a lookup named so holds no name.
      for (const type of ['boolean', 'picklist', 'reference', 'double']) {
        expect(everythingKindOf('Contact', field(name, type)), `${name} ${type}`).toBeUndefined();
      }
    }
    for (const name of [
      'Product_Name__c',
      'File_Name__c',
      'Parent_Account_Name__c',
      'Username__c',
      'Campaign_Name__c',
      'Name_Changed__c',
    ]) {
      expect(everythingKindOf('Contact', field(name, 'string')), name).toBeUndefined();
    }
    expect(everythingKindOf('Product2', field('Full_Name__c', 'string'))).toBeUndefined();
  });

  it('names the name of whoever writes in and of a technician, whose record has no other', () => {
    const required = { nillable: false };
    expect(everythingKindOf('MessagingEndUser', field('Name', 'string', required))).toBe(
      'person_name',
    );
    expect(everythingKindOf('ServiceResource', field('Name', 'string', required))).toBe(
      'person_name',
    );
    for (const object of ['Product2', 'Asset', 'Opportunity', 'Campaign', 'Location']) {
      expect(everythingKindOf(object, field('Name', 'string', required)), object).toBeUndefined();
    }
  });

  it('names what gives back a company or a person whose name is replaced: a website, a profile, a trade name, its numbers', () => {
    expect(everythingKindOf('Account', field('Tradestyle', 'string'))).toBe('company_name');
    expect(everythingKindOf('Account', field('TickerSymbol', 'string'))).toBe('company_identifier');
    expect(everythingKindOf('Lead', field('CompanyDunsNumber', 'string'))).toBe(
      'company_identifier',
    );
    expect(everythingKindOf('Lead', field('Website', 'url'))).toBe('website');
    expect(everythingKindOf('Contact', field('LinkedIn__c', 'url'))).toBe('website');
    // A photo the org serves is written by no one, and a document's link says no one.
    expect(
      everythingKindOf(
        'Contact',
        field('PhotoUrl', 'url', { createable: false, updateable: false }),
      ),
    ).toBeUndefined();
    for (const name of ['Document_Url__c', 'Ticket_Url__c', 'ContentUrl', 'DisplayUrl']) {
      expect(everythingKindOf('Account', field(name, 'url')), name).toBeUndefined();
    }
    for (const name of ['AccountNumber', 'Sic', 'Site']) {
      expect(everythingKindOf('Account', field(name, 'string')), name).toBeUndefined();
    }
  });

  it('names every part of an address, by its compound or by its name, and leaves the precision of its coordinates', () => {
    expect(everythingKindOf('Lead', field('City', 'string'))).toBe('address');
    expect(everythingKindOf('Account', field('BillingStateCode', 'picklist'))).toBe('address');
    expect(everythingKindOf('Account', field('PersonMailingPostalCode', 'string'))).toBe('address');
    expect(everythingKindOf('X__c', field('Home_Address__c', 'string'))).toBe('address');
    expect(
      everythingKindOf(
        'Contact',
        field('MailingLatitude', 'double', { compoundFieldName: 'MailingAddress' }),
      ),
    ).toBe('address');
    expect(
      everythingKindOf(
        'Contact',
        field('MailingGeocodeAccuracy', 'picklist', { compoundFieldName: 'MailingAddress' }),
      ),
    ).toBeUndefined();
  });

  it("names every part of a quote's and of a return's addresses, by name where no describe says the compound", () => {
    for (const prefix of ['QuoteTo', 'Additional', 'Billing', 'Shipping', 'ShipFrom']) {
      for (const [part, type] of [
        ['Street', 'textarea'],
        ['City', 'string'],
        ['State', 'string'],
        ['StateCode', 'picklist'],
        ['PostalCode', 'string'],
        ['Country', 'string'],
        ['CountryCode', 'picklist'],
        ['Latitude', 'double'],
        ['Longitude', 'double'],
      ] as const) {
        expect(everythingKindOf('Quote', field(prefix + part, type)), prefix + part).toBe(
          'address',
        );
      }
    }
    // Its precision says nothing of where, and its other fields are no address.
    for (const [name, type] of [
      ['QuoteToGeocodeAccuracy', 'picklist'],
      ['AdditionalInfo', 'string'],
      ['AdditionalCityCount', 'double'],
      ['BillingFrequency', 'string'],
    ] as const) {
      expect(everythingKindOf('Quote', field(name, type)), name).toBeUndefined();
    }
  });

  it('names every part of an address or a location an admin added, whose compound does not say address', () => {
    const parts = [
      ['Home__Street__s', 'textarea'],
      ['Home__City__s', 'string'],
      ['Home__StateCode__s', 'picklist'],
      ['Home__PostalCode__s', 'string'],
      ['Home__CountryCode__s', 'picklist'],
      ['Home__Latitude__s', 'double'],
      ['ns__Site__Longitude__s', 'double'],
    ] as const;
    for (const [name, type] of parts) {
      // Read by its name, with its compound as the org gives it or without.
      expect(everythingKindOf('Contact', field(name, type)), name).toBe('address');
      expect(
        everythingKindOf('Contact', field(name, type, { compoundFieldName: 'Home__c' })),
        name,
      ).toBe('address');
    }
    for (const [name, type] of [
      ['Home__GeocodeAccuracy__s', 'picklist'],
      ['Home__c', 'address'],
      ['Region_Code__c', 'string'],
      ['Statement__c', 'string'],
      ['Latitude_Tested__c', 'string'],
    ] as const) {
      expect(everythingKindOf('Contact', field(name, type)), name).toBeUndefined();
    }
  });

  it('names what tells the way to an address, and no other directions', () => {
    for (const object of ['Location', 'Address']) {
      expect(everythingKindOf(object, field('DrivingDirections', 'string')), object).toBe(
        'address',
      );
    }
    for (const name of ['Directions__c', 'DrivingLicenseType', 'Driving_Time__c']) {
      expect(everythingKindOf('Location', field(name, 'string')), name).toBeUndefined();
    }
  });

  it('names a part of an address by its compound where its name says nothing, and a coordinate whatever its compound', () => {
    expect(
      everythingKindOf('X', field('DropTown', 'string', { compoundFieldName: 'DropAddress' })),
    ).toBe('address');
    expect(
      everythingKindOf('X', field('DropTown', 'string', { compoundFieldName: 'Name' })),
    ).toBeUndefined();
    // A location's coordinates are parts of `Location`: read by their names on
    // every path, and left by those that gave the compound.
    expect(
      everythingKindOf('Location', field('Latitude', 'double', { compoundFieldName: 'Location' })),
    ).toBe('address');
  });

  it('names a birthdate under any name, and a long text', () => {
    expect(everythingKindOf('Account', field('PersonBirthdate', 'date'))).toBe('birthdate');
    expect(everythingKindOf('X__c', field('Date_Naissance__c', 'date'))).toBe('birthdate');
    expect(everythingKindOf('X__c', field('Signed_On__c', 'date'))).toBeUndefined();
    expect(everythingKindOf('Case', field('Description', 'textarea'))).toBe('free_text');
  });

  it('names a birthdate in German, Spanish, Portuguese, Italian and Dutch, and a date of death', () => {
    for (const name of [
      'Geburtsdatum__c',
      'Geburtstag__c',
      'Geb_Datum__c',
      'Geboren_am__c',
      'Fecha_Nacimiento__c',
      'FechaDeNacimiento__c',
      'Fecha_Nac__c',
      'Data_Nascimento__c',
      'Data_de_Nascimento__c',
      'Data_di_Nascita__c',
      'Geboortedatum__c',
      'Geboorte_Datum__c',
      // Those the rule read by a word on its own, in capitals run together.
      'PatientDOB__c',
      'Date_Naiss__c',
      'Ne_le__c',
      'Born_On__c',
      'DeathDate',
      'Date_of_Death__c',
    ]) {
      expect(everythingKindOf('Contact', field(name, 'date')), name).toBe('birthdate');
      expect(everythingKindOf('Contact', field(name, 'datetime')), name).toBe('birthdate');
      expect(everythingKindOf('Contact', field(name, 'boolean')), name).toBeUndefined();
    }
  });

  it('leaves a date that says no birth: a start, a rebirth, the day a certificate was issued', () => {
    for (const name of [
      'Datum__c',
      'Startdatum__c',
      'Fecha_Inicio__c',
      'Data_Inizio__c',
      'Data_Nascosta__c',
      'Data_Rinascita_Progetto__c',
      'Inicio_Renacimiento__c',
      'Geburtsurkunde_Ausgestellt__c',
      'Fecha_Acta_Nacimiento__c',
      'Data_Certidao_Nascimento__c',
      'Geburtshilfe_Termin__c',
      'Stillborn_Report_Date__c',
      'Deadline__c',
    ]) {
      expect(everythingKindOf('Contact', field(name, 'date')), name).toBeUndefined();
    }
  });

  it('leaves the day a birthday mail was sent, a birth leave ended, a certificate was issued, a death was verified', () => {
    for (const name of [
      'Birthday_Email_Sent_Date__c',
      'Last_Birthday_Card_Sent__c',
      'Birthday_Card_Date__c',
      'Birthday_Voucher_Expiry__c',
      'Birth_Certificate_Issue_Date__c',
      'Birth_Leave_Start__c',
      'Date_Certificat_Naissance__c',
      'Date_Acte_Naissance__c',
      'Fin_Conge_Naissance__c',
      'Date_Envoi_Carte_Naissance__c',
      'Geburtstagsmail_Gesendet_am__c',
      'Geburtstagsgruss_Datum__c',
      'Ultimo_Email_Cumpleanos__c',
      'Fecha_Envio_Felicitacion_Cumpleanos__c',
      'Fecha_Permiso_Nacimiento__c',
      'Data_Envio_Email_Nascimento__c',
      'Data_rilascio_atto_di_nascita__c',
      'Data_Congedo_Nascita__c',
      'Death_Date_Verified_On__c',
      'Date_of_Birth_Checked_Date__c',
      'Birthdate_Last_Updated_At__c',
    ]) {
      expect(everythingKindOf('Contact', field(name, 'date')), name).toBeUndefined();
      expect(everythingKindOf('Contact', field(name, 'datetime')), name).toBeUndefined();
    }
  });

  it('names a birthdate that was verified, or that a card or a certificate gives', () => {
    for (const name of [
      'Verified_Birthdate__c',
      'Verified_Date_of_Birth__c',
      'DOB_Verified__c',
      'Certificate_Birth_Date__c',
      'Card_DOB__c',
      'Email_Recipient_Birthdate__c',
      'Acte_Date_de_naissance__c',
      'Certificado_Fecha_Nacimiento__c',
      'Birthday_This_Year__c',
      'Last_Birthday__c',
      'Verified_Date_of_Death__c',
    ]) {
      expect(everythingKindOf('Contact', field(name, 'date')), name).toBe('birthdate');
    }
  });

  it('names a birthdate typed as a text, where the name says a date of birth and nothing else', () => {
    for (const name of [
      'DOB__c',
      'Date_de_naissance__c',
      'Geburtsdatum__c',
      'Fecha_de_Nacimiento__c',
      'Data_Nascimento__c',
      'Spouse_Birth_Date__c',
      'Birth_Date_Text__c',
    ]) {
      expect(everythingKindOf('Contact', field(name, 'string')), name).toBe('birthdate');
    }
    for (const name of [
      'Lieu_de_naissance__c',
      'Geburtsort__c',
      'Birth_Date_Source__c',
      'Birth_Certificate_Number__c',
      'Birth_Plan__c',
    ]) {
      expect(everythingKindOf('Contact', field(name, 'string')), name).toBeUndefined();
    }
  });

  it('names a checkbox that says something of a person, by its name or its label, and leaves an opt-out, a mere check and one the org computes', () => {
    expect(everythingKindOf('Contact', field('Has_Disability__c', 'boolean'))).toBe('checkbox');
    const labelled = field('Flag_3__c', 'boolean', { label: 'Declared disability' });
    expect(everythingKindOf('Contact', labelled)).toBe('checkbox');
    const computed = { createable: false, updateable: false, calculated: true };
    for (const left of [
      field('Religion_Opt_Out__c', 'boolean'),
      field('Flag_4__c', 'boolean', { label: 'Religion opt-out' }),
      field('Passport_Verified__c', 'boolean', { label: 'Passport Verified' }),
      field('Active__c', 'boolean'),
      field('Has_Disability__c', 'boolean', computed),
    ]) {
      expect(everythingKindOf('Contact', left), left.name).toBeUndefined();
    }
  });

  it('leaves the Id, the lookups, a mere checkbox, the amounts, the stamps and what the org computes', () => {
    for (const f of CONTACT.filter((c) =>
      [
        'Id',
        'AccountId',
        'Name',
        'HasOptedOutOfEmail',
        'Amount__c',
        'Score__c',
        'CreatedDate',
      ].includes(c.name),
    )) {
      expect(everythingKindOf('Contact', f), f.name).toBeUndefined();
    }
    expect(
      everythingKindOf('Contact', field('Notes__c', 'textarea', { calculated: true })),
    ).toBeUndefined();
  });
});

describe('everyPersonalField', () => {
  const detected: PersonalDataField[] = [
    {
      field: CONTACT.find((f) => f.name === 'Email') as DescribedField,
      classification: 'PII',
      detectedBy: 'type',
      pattern: 'email',
    },
    {
      field: CONTACT.find((f) => f.name === 'Reference__c') as DescribedField,
      classification: 'PII',
      detectedBy: 'classification',
      pattern: 'org_classification',
      orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
    },
  ];

  it('adds names, address, birthdate and long text to what the detector and the org named, each once', () => {
    const all = everyPersonalField('Contact', CONTACT, detected);
    expect(all.map((d) => d.field.name)).toEqual([
      'Email',
      'Reference__c',
      'FirstName',
      'LastName',
      'MailingStreet',
      'MailingCity',
      'MailingPostalCode',
      'MailingCountry',
      'MailingLatitude',
      'Birthdate',
      'Description',
    ]);
    // What the org said of a field stays with it.
    expect(all[1].orgClassification?.complianceGroups).toEqual(['GDPR']);
  });

  it('gives each field the rule of the one choice of method the product makes', () => {
    const rules = Object.fromEntries(
      everyPersonalField('Contact', CONTACT, detected).map((d) => [
        d.field.name,
        suggestMaskingRule(d)?.ruleType,
      ]),
    );
    expect(rules).toMatchObject({
      FirstName: 'fake',
      LastName: 'fake',
      MailingStreet: 'fake',
      MailingCity: 'fake',
      MailingPostalCode: 'truncate',
      MailingCountry: 'nullify',
      MailingLatitude: 'nullify',
      Birthdate: 'nullify',
      Description: 'redact',
    });
  });
});

describe('everyPersonalField on what an activity, a case or an email is about', () => {
  const subject = field('Subject', 'string');
  const readOf = (objectApiName: string, named: PersonalDataField[] = []) =>
    everyPersonalField(objectApiName, [subject, field('Status', 'string')], named).map((d) => [
      d.field.name,
      d.pattern,
      suggestMaskingRule(d)?.ruleType,
    ]);

  it('names the subject of an email as that of a task, an event and a case, as a text to read', () => {
    for (const objectApiName of ['Task', 'Event', 'Case', 'EmailMessage', 'emailmessage']) {
      expect(readOf(objectApiName), objectApiName).toEqual([['Subject', 'free_text', 'redact']]);
    }
    expect(readOf('Course__c')).toEqual([]);
  });

  it('reads it as a text where the last records hold an address or a number there, which replaced it whole that day alone', () => {
    const byContent: PersonalDataField = {
      field: subject,
      classification: 'PII',
      detectedBy: 'content',
      pattern: 'email_content',
    };
    expect(readOf('EmailMessage', [byContent])).toEqual([['Subject', 'free_text', 'redact']]);
    // On another object, what its values say of it stands.
    expect(readOf('Course__c', [byContent])).toEqual([['Subject', 'email_content', 'fake']]);
    // What the org says of it stands too.
    const classified: PersonalDataField = {
      ...byContent,
      orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
    };
    expect(readOf('EmailMessage', [classified])[0]![1]).toBe('email_content');
  });
});

describe('everyPersonalField on a text named for a phone or an email address', () => {
  const texts = (...names: string[]) =>
    names.map((name): DescribedField => ({
      name,
      label: name.replace(/__c$/, '').replaceAll('_', ' '),
      type: 'string',
      length: 80,
      createable: true,
      updateable: true,
      nillable: true,
    }));

  it('names it, which no word of the detector does, with the rule a phone or an address takes', () => {
    const all = everyPersonalField(
      'Contact',
      texts('Tel__c', 'SMS_Number__c', 'Portable_perso__c', 'Courriel__c', 'Tel_First_Name__c'),
      [],
    );
    expect(all.map((d) => [d.field.name, d.pattern, suggestMaskingRule(d)?.ruleType])).toEqual([
      ['Tel__c', 'phone', 'preserve_format'],
      ['SMS_Number__c', 'phone', 'preserve_format'],
      ['Portable_perso__c', 'phone', 'preserve_format'],
      ['Courriel__c', 'email', 'fake'],
      // A name, whatever it stands beside.
      ['Tel_First_Name__c', 'person_name', 'fake'],
    ]);
  });

  it('leaves the texts their names give to neither, a list, a checkbox and what the org writes', () => {
    const [list, box, formula] = texts('Phone_Type__c', 'Email_Verified__c', 'Tel_Link__c');
    const all = everyPersonalField(
      'Contact',
      [
        ...texts('Hotel__c', 'Cellar__c', 'Faxon_Code__c', 'Blackmail_Case__c', 'Telemetry__c'),
        { ...list, type: 'picklist' },
        { ...box, type: 'boolean' },
        { ...formula, calculated: true, createable: false, updateable: false },
      ],
      [],
    );
    expect(all.map((d) => d.field.name)).toEqual([]);
  });
});

describe("everyPersonalField on a person's numbers held as numbers", () => {
  /** Labelled as Setup labels a new field, which the detector reads too. */
  const described = (fields: readonly NumberField[]) =>
    fields.map(({ value: _value, name, ...held }) => ({
      ...held,
      name,
      label: name.replace(/__c$/, '').replace(/_/g, ' '),
    }));

  it('lists each once, to be made up, and none of what counts, costs or refers to something', () => {
    const fields = described([...PERSONAL_NUMBERS, ...LOOK_ALIKES, ...COMPUTED_NUMBERS]);
    const named = detectPersonalData(new PIIDetector(), 'Contact', fields);
    // The detector takes "Phone Count" for a phone, by its label.
    expect(named.map((d) => d.field.name)).toContain('Phone_Count__c');

    const computed = new Set(COMPUTED_NUMBERS.map((f) => f.name));
    const all = everyPersonalField('Contact', fields, named).filter((d) => {
      // A formula the detector names stays listed, and no masking writes it.
      if (!computed.has(d.field.name)) return true;
      expect(d.personalNumber, d.field.name).toBeUndefined();
      return false;
    });
    expect(all.map((d) => d.field.name).sort()).toEqual(PERSONAL_NUMBERS.map((f) => f.name).sort());
    for (const found of all) {
      expect(found.personalNumber, found.field.name).toBe(true);
      expect(suggestMaskingRule(found), found.field.name).toEqual({ ruleType: 'fake' });
    }
  });

  it('leaves to be emptied what the detector names and no made-up number fits, a count aside', () => {
    const fields = described([
      numberField('After_Hours_Phone__c', 4521, { precision: 5 }),
      numberField('Phone_Level__c', 3),
      numberField('Phone_Minutes_Used__c', 12),
      // Labelled "Phone", and its name says a sum of something else.
      { ...numberField('Total__c', 33_612_345_678) },
    ]).map((each) => (each.name === 'Total__c' ? { ...each, label: 'Phone' } : each));
    const named = detectPersonalData(new PIIDetector(), 'Contact', fields);
    expect(named).toHaveLength(fields.length);
    expect(
      everyPersonalField('Contact', fields, named).map((found) => [
        found.field.name,
        suggestMaskingRule(found)?.ruleType,
      ]),
    ).toEqual([
      ['After_Hours_Phone__c', 'nullify'],
      ['Phone_Level__c', 'nullify'],
      ['Total__c', 'nullify'],
    ]);
  });

  it('leaves named a count the org classifies as personal, and a score of health', () => {
    const count = field('Phone_Count__c', 'double', { label: 'Phone Count' });
    const byOrg: PersonalDataField = {
      field: count,
      classification: 'PII',
      detectedBy: 'classification',
      pattern: 'org_classification',
      orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
    };
    const score = field('Health_Score__c', 'percent', { label: 'Health Score' });
    const named = [byOrg, ...detectPersonalData(new PIIDetector(), 'Contact', [score])];
    const all = everyPersonalField('Contact', [count, score], named);
    expect(all.map((d) => [d.field.name, d.personalNumber])).toEqual([
      ['Phone_Count__c', undefined],
      ['Health_Score__c', undefined],
    ]);
  });
});

describe('everyPersonalField on the checkboxes', () => {
  it('lists those its name, its label or the org says are about a person, each to be unticked, and no opt-out', () => {
    const gdpr = { complianceGroups: ['GDPR'], classification: 'PII' as const };
    const required = { nillable: false };
    const fields = [
      field('Has_Disability__c', 'boolean', required),
      field('Flag_3__c', 'boolean', { ...required, label: 'Union membership' }),
      field('Flag_9__c', 'boolean', required),
      field('Survey_Opt_Out__c', 'boolean', required),
      field('Active__c', 'boolean', required),
    ];
    const classified = new Map(
      ['Flag_9__c', 'Survey_Opt_Out__c'].map((name) => [
        name.toLowerCase(),
        { name, classification: gdpr },
      ]),
    );
    const listed = everyPersonalField('Contact', fields, [], classified);
    expect(listed.map((d) => [d.field.name, d.classification, d.detectedBy, d.pattern])).toEqual([
      ['Has_Disability__c', 'PHI', 'name', 'personal_checkbox'],
      ['Flag_3__c', 'Confidential', 'name', 'personal_checkbox'],
      ['Flag_9__c', 'PII', 'classification', 'org_classification'],
    ]);
    expect(listed[2].orgClassification).toEqual(gdpr);
    // Never empty, and unticked all the same.
    expect(listed.map((d) => suggestMaskingRule(d))).toEqual(
      Array(3).fill({ ruleType: 'nullify' }),
    );
    expect(everyPersonalField('Contact', fields, []).map((d) => d.field.name)).toEqual([
      'Has_Disability__c',
      'Flag_3__c',
    ]);
  });
});

describe('everythingFieldNames', () => {
  it('lists the fields to add to what a module named, by API name', () => {
    expect(
      everythingFieldNames(
        'Account',
        [
          { name: 'Name', type: 'string', createable: true },
          { name: 'Phone', type: 'phone', createable: true },
          { name: 'BillingCity', type: 'string', createable: true },
          { name: 'Description', type: 'textarea', createable: true },
          { name: 'ParentId', type: 'reference', createable: true },
        ],
        ['phone', 'BillingCity'],
      ),
    ).toEqual(['Name', 'Description']);
  });
});

describe('personalFieldsOfMode', () => {
  const fields = [
    { name: 'Email', type: 'email' },
    { name: 'LastName', type: 'string' },
    { name: 'Description', type: 'textarea' },
  ];
  const detect = (named: ReadonlyArray<{ name: string }>): string[] =>
    named.filter((f) => f.name === 'Email').map((f) => f.name);

  it('gives the detector’s fields in standard, and adds what everything covers after them', () => {
    expect(personalFieldsOfMode(detect, 'Contact', fields, undefined)).toEqual(['Email']);
    expect(personalFieldsOfMode(detect, 'Contact', fields, 'standard')).toEqual(['Email']);
    // A describe that says nothing of who writes a field reads as written, as Forge reads it.
    expect(personalFieldsOfMode(detect, 'Contact', fields, 'everything')).toEqual([
      'Email',
      'LastName',
      'Description',
    ]);
  });
});

describe('isAddressPartNamed', () => {
  it('gives a field to an address by its name alone: a part of a standard one, or a custom field that says it', () => {
    for (const name of [
      'MailingStreet',
      'OtherCity',
      'BillingPostalCode',
      'ShippingState',
      'PersonMailingCountry',
      'Street',
      'Home_Address__c',
      'Ville__c',
      'QuoteToCity',
      'AdditionalPostalCode',
      'Home__Street__s',
      'Home__CountryCode__s',
      'Code_Postal__c',
      'CodePostal__pc',
      'Code_Postal_Facturation__c',
    ]) {
      expect(isAddressPartNamed(name), name).toBe(true);
    }
    for (const name of [
      'Description',
      'Department',
      'StatusCode',
      'Cityscape__c',
      'Title',
      'Code_Promo__c',
      'Code_Postalisation__c',
      'Compte_Postal__c',
    ]) {
      expect(isAddressPartNamed(name), name).toBe(false);
    }
  });

  it('gives a custom list or number to an address by the last word of its name alone', () => {
    for (const [name, type] of [
      ['Billing_City__c', 'picklist'],
      ['Home_Country__c', 'picklist'],
      ['Home_Country_Code__c', 'combobox'],
      ['Geo_Latitude__c', 'double'],
      ['Delivery_Postal_Code__c', 'double'],
      ['Code_Postal__c', 'double'],
      ['Code_Postal_Livraison__c', 'double'],
      ['Code_Postal_2__c', 'picklist'],
      ['Street_No__c', 'double'],
      ['City_2__c', 'picklist'],
      ['City_Name__c', 'picklist'],
      ['MailingState', 'picklist'],
      ['Home__Latitude__s', 'double'],
      ['Billing_State__c', 'picklist'],
      ['Shipping_Country__c', 'picklist'],
      ['Delivery_Country_Code__c', 'picklist'],
      ['Shipping_State_Code__c', 'picklist'],
      ['Delivery_State__c', 'string'],
      // A text is given to one by any word of its name, as it was.
      ['Address_Type__c', 'string'],
      ['Street_Count__c', 'textarea'],
    ]) {
      expect(isAddressPartNamed(name!, type), name).toBe(true);
    }
    for (const [name, type] of [
      ['Street_Count__c', 'double'],
      ['Code_Postal_Count__c', 'double'],
      ['Code_Postal_Valide__c', 'picklist'],
      ['Address_Type__c', 'picklist'],
      ['Address_Verified__c', 'picklist'],
      ['City_Tax_Rate__c', 'double'],
      ['Latitude_Precision__c', 'double'],
      // A status, a market, a dialling code.
      ['Order_State__c', 'picklist'],
      ['State__c', 'picklist'],
      // Pending, shipped, delivered.
      ['Delivery_State__c', 'picklist'],
      ['Shipping_State__c', 'picklist'],
      ['Delivery_State_2__c', 'combobox'],
      ['Country__c', 'picklist'],
      ['Country_of_Origin__c', 'picklist'],
      ['Home_Phone_Country_Code__c', 'picklist'],
      ['Velocity__c', 'double'],
    ]) {
      expect(isAddressPartNamed(name!, type), name).toBe(false);
    }
  });
});

describe('fieldsBeside', () => {
  const alone = field('Direccion__c', 'string');
  const kindsOf = (fields: DescribedField[]) => {
    const beside = fieldsBeside('X__c', fields);
    return Object.fromEntries(fields.map((f) => [f.name, kindBeside('X__c', f, beside)]));
  };

  it('has a word that means something else too read by the other fields of the object, and never by itself', () => {
    expect(kindsOf([alone])).toEqual({ Direccion__c: undefined });
    expect(kindsOf([alone, field('Direccion_2__c', 'string')])).toEqual({
      Direccion__c: undefined,
      Direccion_2__c: undefined,
    });
    expect(kindsOf([alone, field('Home_Street__c', 'string')])).toEqual({
      Direccion__c: 'address',
      Home_Street__c: 'address',
    });
    // One the org computes says it all the same, and is written by no one.
    expect(
      kindsOf([alone, field('Calle__c', 'string', { calculated: true, updateable: false })]),
    ).toEqual({ Direccion__c: 'address', Calle__c: undefined });
  });

  it('takes the field a rule names already for what its word says of an address', () => {
    expect(kindBeside('X__c', alone, NAMED_BY_A_RULE)).toBe('address');
    expect(kindBeside('X__c', field('CAP_Limit__c', 'string'), NAMED_BY_A_RULE)).toBeUndefined();
    expect(isAddressPartNamed('Ort__c')).toBe(false);
    expect(isAddressPartNamed('Ort__c', 'string', NAMED_BY_A_RULE)).toBe(true);
  });

  it('reads the fields of all the records where no describe is at hand, once, when a word asks for them', () => {
    let read = 0;
    const record = (fields: Record<string, unknown>): Record<string, unknown> =>
      new Proxy(fields, { ownKeys: (held) => ((read += 1), Reflect.ownKeys(held)) });
    // An export leaves out what a record holds nothing in: one has the town, another the code.
    const records = [
      record({ Ort__c: 'Köln', Status__c: 'Neu' }),
      record({ PLZ__c: '50667', Status__c: 'Neu' }),
    ];
    const beside = fieldsBesideInRecords('X__c', records);
    expect(isAddressPartNamed('PLZ__c', 'string', beside)).toBe(true);
    expect(isAddressPartNamed('Status__c', 'string', beside)).toBe(false);
    expect(read).toBe(0);
    expect(isAddressPartNamed('Ort__c', 'string', beside)).toBe(true);
    expect(isAddressPartNamed('Ort__c', 'string', beside)).toBe(true);
    expect(read).toBe(records.length);
    expect(
      isAddressPartNamed('Ort__c', 'string', fieldsBesideInRecords('X__c', [{ Ort__c: 'Aula' }])),
    ).toBe(false);
  });
});

describe('everythingEmpties', () => {
  it('says what is written empty whatever the method: a birthdate, a listed state, a website, a number of a company', () => {
    expect(everythingEmpties('birthdate', 'Birthdate')).toBe(true);
    expect(everythingEmpties('website', 'Website')).toBe(true);
    expect(everythingEmpties('company_identifier', 'DunsNumber')).toBe(true);
    expect(everythingEmpties('address', 'MailingState')).toBe(true);
    expect(everythingEmpties('address', 'Home__CountryCode__s')).toBe(true);
    expect(everythingEmpties('address', 'MailingCity')).toBe(false);
    expect(everythingEmpties('person_name', 'LastName')).toBe(false);
    expect(everythingEmpties('company_name', 'Name')).toBe(false);
    expect(everythingEmpties('free_text', 'Description')).toBe(false);
    expect(everythingEmpties(undefined, 'State')).toBe(false);
  });
});

describe('namesSomeoneWhole', () => {
  it("reads the platform's whole names whatever their case, and an admin's by their words", () => {
    for (const [object, name] of [
      ['Case', 'SuppliedName'],
      ['EmailMessage', 'fromname'],
      ['Contact', 'AssistantName'],
      ['Account', 'PersonAssistantName'],
      ['MessagingEndUser', 'Name'],
      ['Contact', 'Spouse_Name__c'],
    ] as const) {
      expect(namesSomeoneWhole(object, name), name).toBe(true);
    }
    // Half a name, a company's as often as a person's, a record's own.
    for (const [object, name] of [
      ['Contact', 'FirstName'],
      ['Quote', 'BillingName'],
      ['Account', 'Name'],
      ['Contact', 'Product_Name__c'],
    ] as const) {
      expect(namesSomeoneWhole(object, name), name).toBe(false);
    }
  });
});

describe('shortTextsOf', () => {
  it('names each text of one line a run writes that no rule names, one that offers its values among them, and no key, picklist or computed field', () => {
    const fields: ShortTextCandidate[] = [
      ...CONTACT,
      field('Title', 'string'),
      field('Order_Number__c', 'string'),
      { ...field('Legacy_Key__c', 'string'), externalId: true },
      { ...field('Badge__c', 'string'), unique: true },
      field('Match_Code__c', 'string'),
      field('Level__c', 'picklist'),
      // What a person types beside the values it offers: a task's subject, an event's.
      field('Subject', 'combobox'),
      field('Code__c', 'string', { autoNumber: true, createable: false, updateable: false }),
      field('Label__c', 'string', { calculated: true, createable: false, updateable: false }),
      field('Secret__c', 'encryptedstring'),
    ];

    expect(
      shortTextsOf('Contact', fields, ['Email', 'reference__c'], ['MATCH_CODE__C']).map(
        (f) => f.name,
      ),
      // One the org encrypts is a text like any other to a user who reads it in clear.
    ).toEqual(['Title', 'Order_Number__c', 'Subject', 'Secret__c']);
  });

  it('names no field the mode itself names, a person’s or a company’s name, an address part', () => {
    const fields = [
      field('FirstName', 'string'),
      field('City', 'string'),
      field('Company', 'string'),
      field('Site', 'string'),
    ];
    expect(shortTextsOf('Lead', fields, []).map((f) => f.name)).toEqual(['Site']);
  });
});
