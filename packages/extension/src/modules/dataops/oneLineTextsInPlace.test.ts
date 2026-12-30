import { describe, expect, it } from 'vitest';

import { AnonymizationEngine } from './AnonymizationEngine.js';
import type { DescribedField } from './DataQualityScanner.js';
import type { RuleOnItsField } from './fieldTakes.js';
import {
  isLookedForInOneLine,
  readsAsOneLine,
  textsOfOneLine,
  withoutThoseOfAContact,
} from './oneLineTextsInPlace.js';
import { detectPersonalData } from './personalDataFields.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';

/** A field people write, as a describe gives it. */
function field(name: string, type: string, extra: Partial<DescribedField> = {}): DescribedField {
  return { name, label: name, type, createable: true, updateable: true, nillable: true, ...extra };
}

const asContact = (fields: readonly DescribedField[]) =>
  detectPersonalData(new PIIDetector(), 'Contact', fields);

const namesOf = (objectApiName: string, fields: DescribedField[], named: string[] = []) => {
  const { read, keys } = textsOfOneLine(objectApiName, fields, named, asContact);
  return { read: read.map((d) => d.field.name), keys };
};

describe('textsOfOneLine', () => {
  it('reads each text of one line an update may write that nothing names, and no list, number or lookup', () => {
    const fields = [
      field('Name', 'string'),
      field('NextStep', 'string'),
      field('Location', 'combobox'),
      field('Secret__c', 'encryptedstring'),
      field('Email__c', 'email'),
      field('StageName', 'picklist'),
      field('Amount', 'currency'),
      field('AccountId', 'reference'),
      field('Description', 'textarea'),
      field('Set_Once__c', 'string', { updateable: false }),
      field('Auto__c', 'string', { createable: false, updateable: false }),
      field('Phone_Text__c', 'string'),
    ];
    expect(namesOf('Opportunity', fields, ['Phone_Text__c'])).toEqual({
      read: ['Name', 'NextStep', 'Location', 'Secret__c'],
      keys: [],
    });
  });

  it('leaves those a write finds records by, an External ID and a unique field, and names them', () => {
    const fields = [
      field('Name', 'string'),
      field('Legacy__c', 'string', { externalId: true }),
      field('Badge__c', 'string', { unique: true }),
      // One a rule of its own names already is no text left.
      field('Mail_Key__c', 'string', { externalId: true }),
    ];
    expect(namesOf('Visit__c', fields, ['Mail_Key__c'])).toEqual({
      read: ['Name'],
      keys: ['Legacy__c', 'Badge__c'],
    });
  });

  it('leaves an encrypted text the user reads masked, and names it apart', () => {
    const fields = [
      field('Name', 'string'),
      field('Secret__c', 'encryptedstring'),
      field('Secret_Key__c', 'encryptedstring', { externalId: true }),
    ];
    const { read, keys, readMasked } = textsOfOneLine('Visit__c', fields, [], asContact, [
      'Secret__c',
      'Secret_Key__c',
    ]);
    expect(read.map((d) => d.field.name)).toEqual(['Name']);
    expect(keys).toEqual([]);
    expect(readMasked).toEqual(['Secret__c', 'Secret_Key__c']);
  });

  it('leaves to the contact’s rule a field of a person account the detector names under the contact’s name', () => {
    const fields = [
      field('Site', 'string'),
      field('National_Id__pc', 'string'),
      field('Loyalty_Level__pc', 'string'),
    ];
    expect(namesOf('Account', fields).read).toEqual(['Site', 'Loyalty_Level__pc']);
    // On another object, a suffix says nothing of a contact.
    expect(namesOf('Visit__c', [field('National_Id__pc', 'string')]).read).toEqual([
      'National_Id__pc',
    ]);
  });
});

describe('withoutThoseOfAContact', () => {
  it('drops a rule read for what it may hold where a contact’s rule names the same field, and no other', () => {
    const rule = (fieldPattern: string) => ({ fieldPattern });
    const badge = rule('Contact.Badge__c');
    const held = rule('Account.Badge__pc');
    const other = rule('Account.Level__pc');
    const site = rule('Account.Site');
    const named = rule('Account.PersonTitle');
    const title = rule('Contact.Title');
    const rules = [badge, held, other, site, named, title];

    expect(withoutThoseOfAContact(rules, new Set([held, other, site]))).toEqual([
      badge,
      other,
      site,
      named,
      title,
    ]);
    // Both read for what they may hold: the account's own stays.
    expect(withoutThoseOfAContact([badge, held], new Set([badge, held]))).toEqual([badge, held]);
  });
});

describe('readsAsOneLine', () => {
  it('reads as one a text of one line, and no long text nor what an activity, a case or an email is about', () => {
    const on = (objectApiName: string, fieldApiName: string, type?: string) =>
      readsAsOneLine({ objectApiName, fieldApiName, ...(type ? { takes: { type } } : {}) });

    expect(on('Opportunity', 'Name', 'string')).toBe(true);
    expect(on('Event', 'Location', 'ComboBox')).toBe(true);
    expect(on('Visit__c', 'Subject', 'string')).toBe(true);
    expect(on('Opportunity', 'Description', 'textarea')).toBe(false);
    for (const about of ['Task', 'Event', 'Case', 'EmailMessage']) {
      expect(on(about, 'Subject', 'string'), about).toBe(false);
    }
    // The org did not say the type: read as it always was.
    expect(on('Opportunity', 'Name')).toBe(false);
  });
});

describe('isLookedForInOneLine', () => {
  it('leaves out the parts of an address, whose words are words of a sentence', () => {
    expect(isLookedForInOneLine('LastName')).toBe(true);
    expect(isLookedForInOneLine(undefined)).toBe(true);
    expect(isLookedForInOneLine('MailingCity')).toBe(false);
  });
});

describe('a text of one line a run of everything recognized redacts', () => {
  const rule = (
    fieldApiName: string,
    method: RuleOnItsField['method'],
    type: string,
    objectApiName = 'Contact',
  ): RuleOnItsField => ({ objectApiName, fieldApiName, method, config: {}, takes: { type } });
  const RULES = [
    rule('FirstName', 'fake', 'string'),
    rule('LastName', 'fake', 'string'),
    rule('Email', 'fake', 'email'),
    rule('MailingCity', 'fake', 'string'),
    rule('Website__c', 'nullify', 'url'),
    rule('Title', 'redact', 'string'),
  ];
  const HELD = {
    FirstName: 'Cordelia',
    LastName: 'Fairbourne',
    Email: 'cordelia@corp-sample.test',
    MailingCity: 'Nice',
    Website__c: 'https://fairbourne-lamps.test',
  };
  const engine = (everything = true) =>
    new AnonymizationEngine(undefined, 'k'.repeat(64), everything);
  const titleOf = (Title: string, everything = true): unknown =>
    engine(everything).anonymize([{ ...HELD, Title }], RULES)[0].Title;

  it('loses the name, the address, the IBAN and the web address of its record, the rest kept', () => {
    const [written] = engine().anonymize(
      [{ ...HELD, Title: 'Dossier Cordelia Fairbourne' }],
      RULES,
    );
    expect(written.Title).toBe(`Dossier ${String(written.FirstName)} ${String(written.LastName)}`);
    expect(titleOf('Copy to cordelia@corp-sample.test')).not.toContain('cordelia@');
    expect(titleOf('Paid from FR7630006000011234567890189')).toBe('Paid from [IBAN]');
    expect(titleOf('See https://fairbourne-lamps.test')).not.toContain('fairbourne');
  });

  it('keeps a code, a job title and a city that is a word of the sentence', () => {
    for (const text of [
      'Commande 0123456789',
      'REF-2024-000123',
      'EAN 3017620422003',
      'Dean of Students',
      'Nice to meet you',
    ]) {
      expect(titleOf(text), text).toBe(text);
    }
  });

  it('is read as a long text by a rule of a template of someone’s, as before', () => {
    expect(titleOf('Commande 0123456789', false)).not.toBe('Commande 0123456789');
  });

  it('is not how a subject is read, which goes as the text below it does', () => {
    const rules = [
      rule('Subject', 'redact', 'string', 'EmailMessage'),
      rule('TextBody', 'redact', 'textarea', 'EmailMessage'),
    ];
    const said = 'Rappeler le 0123456789';
    const [written] = engine().anonymize([{ Subject: said, TextBody: said }], rules);
    expect(written.Subject).not.toBe(said);
    expect(written.Subject).toBe(written.TextBody);
  });
});
