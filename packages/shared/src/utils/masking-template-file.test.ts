import { describe, expect, it } from 'vitest';

import { savedTemplateRuleSchema } from '../constants/saved-anonymization-templates.js';
import type { PiiInventoryResult } from '../types/dataops.types.js';
import {
  maskingTemplateFileName,
  maskingTemplateFileOf,
  maskingTemplateFileText,
  rulesFromInventory,
} from './masking-template-file.js';

/** Node's own, which this package has no types of. */
declare const process: { cpuUsage: (from?: unknown) => { user: number } };

/** A template as the host lists it: descriptions on each rule, settings where a method needs one. */
const LISTED = {
  id: 'tpl-saved-1',
  name: 'Contacts, hashed',
  description: 'Kept on this machine',
  complianceFramework: 'custom',
  saved: true,
  rules: [
    { fieldPattern: 'Contact.Email', ruleType: 'hash', description: 'Hash the email.' },
    {
      fieldPattern: 'Contact.Phone',
      ruleType: 'mask',
      description: 'Keep the last four.',
      config: { maskKeepLast: 4 },
    },
    {
      fieldPattern: 'Contact.MailingPostalCode',
      ruleType: 'truncate',
      description: '',
      config: { truncateLength: 3, truncateKeep: 'first' as const },
    },
    {
      fieldPattern: 'Account.Website',
      ruleType: 'constant',
      description: '',
      config: { constantValue: 'https://example.com' },
    },
  ],
};

describe('maskingTemplateFileOf', () => {
  it('writes the name and each rule with its field, method and setting, and nothing else', () => {
    expect(maskingTemplateFileOf(LISTED)).toEqual({
      name: 'Contacts, hashed',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'hash' },
        { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 4 } },
        {
          fieldPattern: 'Contact.MailingPostalCode',
          ruleType: 'truncate',
          config: { truncateLength: 3, truncateKeep: 'first' },
        },
        {
          fieldPattern: 'Account.Website',
          ruleType: 'constant',
          config: { constantValue: 'https://example.com' },
        },
      ],
    });
  });

  it('never writes a salt, whatever a rule handed to it carries', () => {
    const salted = {
      name: 'Hashed',
      rules: [
        {
          fieldPattern: 'Contact.Email',
          ruleType: 'hash',
          config: { hashSalt: 'a-secret', hashAlgorithm: 'sha256' },
        },
      ],
    };
    const text = maskingTemplateFileText(salted);
    expect(text).not.toContain('a-secret');
    expect(text).not.toMatch(/salt/i);
    expect(JSON.parse(text)).toEqual({
      name: 'Hashed',
      rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash' }],
    });
  });

  it('gives every rule in the shape a masking set of sandforge.yaml takes, its keys held strict', () => {
    for (const rule of maskingTemplateFileOf(LISTED).rules) {
      expect(
        Object.keys(rule).every((key) => ['fieldPattern', 'ruleType', 'config'].includes(key)),
      ).toBe(true);
      expect(savedTemplateRuleSchema.safeParse(rule).success).toBe(true);
    }
  });

  it('refuses a rule whose method a saved template cannot take, rather than leave it out', () => {
    expect(() =>
      maskingTemplateFileOf({
        name: 'Odd',
        rules: [{ fieldPattern: 'Contact.Email', ruleType: 'encrypt' }],
      }),
    ).toThrow(/Contact\.Email.*encrypt/);
  });
});

describe('maskingTemplateFileName', () => {
  it('names the file after the template, in lower case words', () => {
    expect(maskingTemplateFileName('GDPR Standard')).toBe('gdpr-standard.masking.json');
    expect(maskingTemplateFileName('Contacts — été 2026!')).toBe('contacts-ete-2026.masking.json');
  });

  it('names a file in linear time whatever runs of dashes the name holds', () => {
    // The processor's time: a busy machine's clock counts what it gave to others.
    const started = process.cpuUsage();
    expect(maskingTemplateFileName(`${'-'.repeat(100_000)}x`)).toBe('x.masking.json');
    expect(maskingTemplateFileName(`x${'-'.repeat(100_000)}`)).toBe('x.masking.json');
    expect(process.cpuUsage(started).user).toBeLessThan(1_000_000);
  });

  it('trims the dash a cut at 60 characters leaves at the end', () => {
    expect(maskingTemplateFileName(`${'a'.repeat(59)} b`)).toBe(`${'a'.repeat(59)}.masking.json`);
  });

  it('falls back on a plain name when nothing of the name is left', () => {
    expect(maskingTemplateFileName('***')).toBe('template.masking.json');
  });
});

/** An inventory of two objects, one of them refused. */
const INVENTORY: PiiInventoryResult = {
  orgId: 'org-1',
  scannedAt: '2026-12-02T10:00:00.000Z',
  sampleSize: 200,
  objects: [
    {
      status: 'scanned',
      objectApiName: 'Contact',
      label: 'Contact',
      sampled: 12,
      nameField: null,
      fields: [
        {
          fieldApiName: 'Email',
          label: 'Email',
          classification: 'PII',
          detectedBy: 'type',
          pattern: 'email_type',
          filled: 10,
          suggestedRule: { ruleType: 'fake' },
        },
        {
          fieldApiName: 'MailingPostalCode',
          label: 'Mailing Zip/Postal Code',
          classification: 'PII',
          detectedBy: 'name',
          pattern: 'address',
          filled: 8,
          suggestedRule: {
            ruleType: 'truncate',
            config: { truncateLength: 2, truncateKeep: 'first' },
          },
        },
        {
          fieldApiName: 'Full_Name__c',
          label: 'Full name',
          classification: 'PII',
          detectedBy: 'name',
          pattern: 'person_name',
          filled: 3,
        },
      ],
    },
    { status: 'failed', objectApiName: 'Lead', message: 'The org refused the describe.' },
  ],
};

describe('rulesFromInventory', () => {
  it('gives a rule to every field the inventory found and proposed a method for', () => {
    expect(rulesFromInventory(INVENTORY)).toEqual({
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'fake' },
        {
          fieldPattern: 'Contact.MailingPostalCode',
          ruleType: 'truncate',
          config: { truncateLength: 2, truncateKeep: 'first' },
        },
      ],
      unruled: ['Contact.Full_Name__c'],
      unread: ['Lead'],
    });
  });

  it('gives no rule to a field of the users, whom no masking writes, and names it', () => {
    const users: PiiInventoryResult = {
      ...INVENTORY,
      objects: [{ ...INVENTORY.objects[0]!, objectApiName: 'User' }, INVENTORY.objects[0]!],
    };
    const { rules, unruled } = rulesFromInventory(users);
    expect(rules.map((rule) => rule.fieldPattern)).toEqual([
      'Contact.Email',
      'Contact.MailingPostalCode',
    ]);
    expect(unruled).toEqual([
      'User.Email',
      'User.MailingPostalCode',
      'User.Full_Name__c',
      'Contact.Full_Name__c',
    ]);
  });

  it('gives a field one rule, however many objects of the inventory name it', () => {
    const twice: PiiInventoryResult = {
      ...INVENTORY,
      objects: [INVENTORY.objects[0]!, { ...INVENTORY.objects[0]!, objectApiName: 'contact' }],
    };
    expect(rulesFromInventory(twice).rules.map((rule) => rule.fieldPattern)).toEqual([
      'Contact.Email',
      'Contact.MailingPostalCode',
    ]);
  });
});
