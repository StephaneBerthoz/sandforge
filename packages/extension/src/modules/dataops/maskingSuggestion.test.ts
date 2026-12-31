import { describe, expect, it } from 'vitest';
import { savedTemplateRuleSchema } from '@sandforge/shared';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { PERSONA_FIELD_MAP } from '../autopilot/SmartAnonymizer.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import type { DescribedField } from './DataQualityScanner.js';
import { FAKE_TOKEN_LENGTH, POSTAL_CODE_KEPT, suggestMaskingRule } from './maskingSuggestion.js';
import { HASH_LENGTH } from './methodsThatDo.js';
import { detectPersonalData, type PersonalDataField } from './personalDataFields.js';

/** A described field, writable and nillable unless told otherwise. */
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

/** A field as the detector names it: by name unless told otherwise. */
function found(
  described: DescribedField,
  pattern: string,
  extra: Partial<Omit<PersonalDataField, 'field'>> = {},
): PersonalDataField {
  return { field: described, classification: 'PII', detectedBy: 'name', pattern, ...extra };
}

describe('suggestMaskingRule', () => {
  it('makes up a name, an email and an address, as the persona of the record holds them', () => {
    expect(suggestMaskingRule(found(field('FirstName', 'string'), 'person_name'))).toEqual({
      ruleType: 'fake',
    });
    expect(suggestMaskingRule(found(field('Email', 'email'), 'email_type'))).toEqual({
      ruleType: 'fake',
    });
    expect(suggestMaskingRule(found(field('MailingStreet', 'textarea'), 'mailing_street'))).toEqual(
      { ruleType: 'fake' },
    );
    expect(suggestMaskingRule(found(field('Street', 'textarea'), 'street'))).toEqual({
      ruleType: 'fake',
    });
    expect(suggestMaskingRule(found(field('Maiden_Name__c', 'string'), 'person_name'))).toEqual({
      ruleType: 'fake',
    });
    expect(suggestMaskingRule(found(field('Home_Address__c', 'textarea'), 'address'))).toEqual({
      ruleType: 'fake',
    });
  });

  it('makes up a name that stands beside a contact point, which holds no digit to zero', () => {
    for (const name of ['Tel_First_Name__c', 'Phone_First_Name__c', 'Telefono_Apellido__c']) {
      expect(suggestMaskingRule(found(field(name, 'string'), 'person_name')), name).toEqual({
        ruleType: 'fake',
      });
    }
    // The type says it first.
    expect(suggestMaskingRule(found(field('Mobile_Last_Name__c', 'phone'), 'phone'))).toEqual({
      ruleType: 'preserve_format',
    });
  });

  it('writes a number over a phone in the mode everything, where the shape alone is one for all', () => {
    for (const phone of [field('OtherPhone', 'phone'), field('Tel__c', 'string')]) {
      expect(suggestMaskingRule(found(phone, 'phone'), true), phone.name).toEqual({
        ruleType: 'fake',
      });
    }
  });

  it('reads a text named for a phone or an email address in the languages the product speaks', () => {
    for (const name of ['Telefono__c', 'Handynummer__c', 'Celular__c', 'Cellulare__c']) {
      expect(suggestMaskingRule(found(field(name, 'string'), 'phone')), name).toEqual({
        ruleType: 'preserve_format',
      });
    }
    expect(suggestMaskingRule(found(field('Correo__c', 'string'), 'email'))).toEqual({
      ruleType: 'fake',
    });
  });

  it("makes up a person's number held as a number, in a template of everything recognized alone", () => {
    const mobile = found(field('Mobile__c', 'double'), 'phone', { personalNumber: true });
    expect(suggestMaskingRule(mobile)).toEqual({ ruleType: 'fake' });
    expect(suggestMaskingRule({ ...mobile, personalNumber: undefined })).toEqual({
      ruleType: 'nullify',
    });
    // One the org takes each value of once follows the rule of the texts: emptied, or its own.
    const unique = (nillable: boolean) =>
      found(field('Mobile__c', 'double', { unique: true, nillable }), 'phone', {
        personalNumber: true,
      });
    expect(suggestMaskingRule(unique(true))).toEqual({ ruleType: 'nullify' });
    expect(suggestMaskingRule(unique(false))).toEqual({ ruleType: 'fake' });
  });

  it('makes up a phone where the engine writes a number no one answers, and zeroes the digits elsewhere', () => {
    // The persona's number, +1-555-…: an area code no one is given.
    expect(suggestMaskingRule(found(field('MobilePhone', 'phone'), 'phone_type'))).toEqual({
      ruleType: 'fake',
    });
    expect(suggestMaskingRule(found(field('PersonMobilePhone', 'phone'), 'phone_type'))).toEqual({
      ruleType: 'fake',
    });
    // Any other phone field: Fake writes `fake_…`, which a validation rule on
    // the format refuses; Preserve format keeps the shape, every digit a zero.
    expect(suggestMaskingRule(found(field('AssistantPhone', 'phone'), 'phone_type'))).toEqual({
      ruleType: 'preserve_format',
    });
    expect(
      suggestMaskingRule(
        found(field('Whatsapp__c', 'string'), 'phone_content', { detectedBy: 'content' }),
      ),
    ).toEqual({ ruleType: 'preserve_format' });
  });

  it('keeps the first characters of a postal code, the region alone', () => {
    const kept = { truncateLength: POSTAL_CODE_KEPT, truncateKeep: 'first' };
    expect(POSTAL_CODE_KEPT).toBe(2);
    expect(suggestMaskingRule(found(field('MailingPostalCode', 'string'), 'address'))).toEqual({
      ruleType: 'truncate',
      config: kept,
    });
    expect(suggestMaskingRule(found(field('Zip_Code__c', 'string'), 'address'))).toEqual({
      ruleType: 'truncate',
      config: kept,
    });
    expect(suggestMaskingRule(found(field('Code_Postal__c', 'string'), 'classification'))).toEqual({
      ruleType: 'truncate',
      config: kept,
    });
  });

  it('keeps as little of a postal code named in another language, and empties a province', () => {
    const kept = {
      ruleType: 'truncate',
      config: { truncateLength: POSTAL_CODE_KEPT, truncateKeep: 'first' },
    };
    for (const name of ['PLZ__c', 'CAP__c', 'CEP__c', 'Codigo_Postal__c', 'Codice_Postale__c']) {
      expect(suggestMaskingRule(found(field(name, 'string'), 'address')), name).toEqual(kept);
    }
    for (const name of ['Provincia__c', 'Bundesland__c']) {
      expect(suggestMaskingRule(found(field(name, 'string'), 'address')), name).toEqual({
        ruleType: 'nullify',
      });
    }
    // A town beside the code in one field is made up whole, and a cap classified by the org is no code.
    for (const [name, pattern] of [
      ['PLZ_Ort__c', 'address'],
      ['Strasse__c', 'address'],
      ['CAP__c', 'classification'],
    ] as const) {
      expect(suggestMaskingRule(found(field(name, 'string'), pattern)), name).toEqual({
        ruleType: 'fake',
      });
    }
  });

  it('empties a state or a country, which a picklist of states refuses made up', () => {
    expect(suggestMaskingRule(found(field('MailingState', 'string'), 'address'))).toEqual({
      ruleType: 'nullify',
    });
    expect(suggestMaskingRule(found(field('OtherCountryCode', 'picklist'), 'address'))).toEqual({
      ruleType: 'nullify',
    });
  });

  it('hashes an identifier, and masks it whole where the digest would not fit', () => {
    expect(
      suggestMaskingRule(
        found(field('IBAN__c', 'string', { length: 64 }), 'iban', { classification: 'PCI' }),
      ),
    ).toEqual({ ruleType: 'hash' });
    expect(suggestMaskingRule(found(field('SSN__c', 'string', { length: 11 }), 'ssn'))).toEqual({
      ruleType: 'mask',
    });
    expect(
      suggestMaskingRule(
        found(field('Card__c', 'encryptedstring', { length: 175 }), 'credit_card'),
      ),
    ).toEqual({ ruleType: 'hash' });
    expect(
      suggestMaskingRule(
        found(field('Notes__c', 'string', { length: 255 }), 'ssn_content', {
          detectedBy: 'content',
        }),
      ),
    ).toEqual({ ruleType: 'hash' });
    // A number field holds no digest.
    expect(suggestMaskingRule(found(field('Account_Number__c', 'double'), 'bank_account'))).toEqual(
      { ruleType: 'nullify' },
    );
  });

  it('empties a field where no two records may hold one value, or records are matched on, whatever it holds', () => {
    for (const each of [
      { unique: true },
      { externalId: true },
      { unique: true, externalId: true },
    ]) {
      for (const [name, type, pattern] of [
        ['Passport__c', 'string', 'passport'],
        ['Login_Email__c', 'email', 'email_type'],
        ['Whatsapp__c', 'phone', 'phone_type'],
        ['Badge_Name__c', 'string', 'person_name'],
        ['Zip_Code__c', 'string', 'address'],
        ['SSN__c', 'double', 'ssn'],
      ]) {
        expect(
          suggestMaskingRule(found(field(name, type, { length: 20, ...each }), pattern)),
        ).toEqual({ ruleType: 'nullify' });
      }
    }
  });

  it('gives each record a value of its own in such a field where the org requires one', () => {
    const required = { unique: true, nillable: false };
    const ruleOf = (type: string, pattern: string, length?: number) =>
      suggestMaskingRule(found(field('Passport__c', type, { ...required, length }), pattern));

    expect(ruleOf('string', 'passport', 64)).toEqual({ ruleType: 'hash' });
    // Mask, which the length alone would give, is one value for every record.
    expect(ruleOf('string', 'passport', 20)).toEqual({ ruleType: 'fake' });
    expect(ruleOf('string', 'passport', 8)).toEqual({ ruleType: 'fake' });
    expect(ruleOf('email', 'email_type', 80)).toEqual({ ruleType: 'fake' });
    expect(ruleOf('phone', 'phone_type', 40)).toEqual({ ruleType: 'fake' });
    expect(ruleOf('double', 'ssn')).toEqual({ ruleType: 'fake' });
  });

  it('gives any other field the rule it had, and a unique one no user may write none', () => {
    const plain = { unique: false, externalId: false, length: 20 };
    expect(suggestMaskingRule(found(field('Passport__c', 'string', plain), 'passport'))).toEqual({
      ruleType: 'mask',
    });
    expect(
      suggestMaskingRule(found(field('Badge_Name__c', 'string', plain), 'person_name')),
    ).toEqual({ ruleType: 'fake' });
    expect(
      suggestMaskingRule(
        found(field('Passport__c', 'string', { unique: true, updateable: false }), 'passport'),
      ),
    ).toBeUndefined();
  });

  it('empties a birthdate and any other date about a person', () => {
    expect(suggestMaskingRule(found(field('Birthdate', 'date'), 'birthdate'))).toEqual({
      ruleType: 'nullify',
    });
    expect(suggestMaskingRule(found(field('Hired_On__c', 'datetime'), 'classification'))).toEqual({
      ruleType: 'nullify',
    });
  });

  it('empties a website and a number of a company, which give back the name replaced, or writes a token where the org requires one', () => {
    for (const [name, type, pattern] of [
      ['Website', 'url', 'website'],
      ['DunsNumber', 'string', 'company_identifier'],
    ] as const) {
      expect(suggestMaskingRule(found(field(name, type), pattern)), name).toEqual({
        ruleType: 'nullify',
      });
      expect(
        suggestMaskingRule(found(field(name, type, { nillable: false }), pattern)),
        name,
      ).toEqual({ ruleType: 'fake' });
    }
  });

  it('empties a special category and any picked value', () => {
    expect(
      suggestMaskingRule(
        found(field('Religion__c', 'picklist'), 'religion', { classification: 'Confidential' }),
      ),
    ).toEqual({ ruleType: 'nullify' });
    expect(suggestMaskingRule(found(field('Gender__c', 'string'), 'gender'))).toEqual({
      ruleType: 'nullify',
    });
    expect(suggestMaskingRule(found(field('Salutation', 'picklist'), 'salutation'))).toEqual({
      ruleType: 'nullify',
    });
  });

  it('redacts a long text, the personal data it holds replaced and the rest kept', () => {
    expect(
      suggestMaskingRule(
        found(field('Description', 'textarea'), 'email_content', { detectedBy: 'content' }),
      ),
    ).toEqual({ ruleType: 'redact' });
    expect(
      suggestMaskingRule(
        found(field('Comments__c', 'textarea', { nillable: false }), 'classification'),
      ),
    ).toEqual({ ruleType: 'redact' });
  });

  it('redacts a text of one line a masking of everything reads, and what an email is about, encrypted or typed over a list', () => {
    for (const type of ['string', 'combobox', 'encryptedstring']) {
      for (const pattern of ['one_line_text', 'free_text']) {
        expect(suggestMaskingRule(found(field('Subject', type), pattern)), type).toEqual({
          ruleType: 'redact',
        });
      }
    }
    expect(
      suggestMaskingRule(found(field('Name', 'string', { updateable: false }), 'one_line_text')),
    ).toBeUndefined();
  });

  it('empties a long text that is personal as a whole, which redact would leave', () => {
    expect(
      suggestMaskingRule(
        found(field('Diagnosis__c', 'textarea'), 'diagnosis', { classification: 'PHI' }),
      ),
    ).toEqual({ ruleType: 'nullify' });
    expect(
      suggestMaskingRule(
        found(field('Religious_Beliefs__c', 'textarea'), 'religion', {
          classification: 'Confidential',
        }),
      ),
    ).toEqual({ ruleType: 'nullify' });
  });

  it('writes a made-up token over any other text, or masks it where the token would not fit', () => {
    expect(
      suggestMaskingRule(found(field('Reference__c', 'string', { length: 40 }), 'classification')),
    ).toEqual({ ruleType: 'fake' });
    expect(
      suggestMaskingRule(found(field('Badge__c', 'string', { length: 8 }), 'classification')),
    ).toEqual({ ruleType: 'mask' });
  });

  it('proposes nothing for a field a run cannot write', () => {
    expect(
      suggestMaskingRule(found(field('Email_Summary__c', 'string', { calculated: true }), 'email')),
    ).toBeUndefined();
    expect(
      suggestMaskingRule(found(field('Email', 'email', { updateable: false }), 'email_type')),
    ).toBeUndefined();
    expect(
      suggestMaskingRule(found(field('Badge_Number__c', 'string', { autoNumber: true }), 'ssn')),
    ).toBeUndefined();
  });

  it('proposes no emptying of a field the org requires, and a token over its text', () => {
    expect(
      suggestMaskingRule(found(field('Birthdate__c', 'date', { nillable: false }), 'birthdate')),
    ).toBeUndefined();
    expect(
      suggestMaskingRule(found(field('Gender__c', 'picklist', { nillable: false }), 'gender')),
    ).toBeUndefined();
    expect(
      suggestMaskingRule(found(field('Notes__c', 'textarea', { nillable: false }), 'medical')),
    ).toEqual({ ruleType: 'fake' });
  });

  it('gives every rule it proposes in the shape a saved template takes', () => {
    const fields = [
      field('FirstName', 'string'),
      field('Email', 'email'),
      field('Phone', 'phone'),
      field('AssistantPhone', 'phone'),
      field('MailingPostalCode', 'string'),
      field('Birthdate', 'date'),
      field('Description', 'textarea'),
      field('Passport_Number__c', 'string', { length: 20 }),
      field('Medical_Notes__c', 'textarea'),
    ];
    const detected = detectPersonalData(new PIIDetector(), 'Contact', fields);
    expect(detected.length).toBeGreaterThan(4);
    for (const d of detected) {
      const rule = suggestMaskingRule(d);
      if (rule === undefined) continue;
      expect(
        savedTemplateRuleSchema.safeParse({ fieldPattern: `Contact.${d.field.name}`, ...rule })
          .success,
      ).toBe(true);
    }
  });

  it('holds its lengths to what the engine writes', () => {
    const engine = new AnonymizationEngine(undefined, 'a-key-for-the-test');
    const rule = (method: 'hash' | 'fake', fieldApiName: string) => ({
      objectApiName: 'Contact',
      fieldApiName,
      method,
      config: method === 'hash' ? { hashSalt: 'k' } : {},
    });
    expect(engine.applyRule('A12345678', rule('hash', 'Ref__c'))).toHaveLength(HASH_LENGTH);
    expect(engine.applyRule('A12345678', rule('fake', 'Ref__c'))).toHaveLength(FAKE_TOKEN_LENGTH);
  });

  it('makes a phone up exactly where the persona of the record has one, and zeroes the digits elsewhere', () => {
    const personaPhones = Object.entries(PERSONA_FIELD_MAP)
      .filter(([, kind]) => kind === 'phone')
      .map(([name]) => name);
    expect(personaPhones).toContain('Phone');
    for (const name of personaPhones) {
      expect(suggestMaskingRule(found(field(name, 'phone'), 'phone_type'))?.ruleType).toBe('fake');
    }
    for (const name of [
      'AssistantPhone',
      'OtherPhone',
      'Fax',
      'Phone__c',
      'PersonAssistantPhone',
    ]) {
      expect(suggestMaskingRule(found(field(name, 'phone'), 'phone_type'))?.ruleType).toBe(
        'preserve_format',
      );
    }
  });
});
