import { describe, expect, it } from 'vitest';
import type { OrgFieldClassification } from '@sandforge/shared';

import { PIIDetector } from '../../../core/precheck/PIIDetector.js';
import { replayMaskingOf, type ReplayMaskedField } from './replayMasking.js';

/*
 * What a replay that masks does to each field of a contact, read on the
 * other org's describe: the detector's fields, the org's classification, the
 * mode's, and the free text redacted.
 */

const field = (name: string, type: string, extra: Partial<ReplayMaskedField> = {}) => ({
  name,
  type,
  createable: true,
  ...extra,
});

const CONTACT: ReplayMaskedField[] = [
  field('LastName', 'string', { length: 80 }),
  field('FirstName', 'string', { length: 40 }),
  field('Email', 'email', { length: 80 }),
  field('MailingCity', 'string', { length: 40 }),
  field('Badge__c', 'string', { length: 20 }),
  field('Hired__c', 'date'),
  field('Card__c', 'string', { length: 19 }),
  field('Description', 'textarea', { length: 32000 }),
  field('Notes__c', 'textarea', { length: 32000 }),
  field('AccountId', 'reference'),
  // The other org sets it itself: never written, never masked.
  field('Score__c', 'string', { createable: false }),
];

const CLASSIFIED = new Map<string, OrgFieldClassification>([
  ['badge__c', { complianceGroups: ['GDPR'], classification: 'PII' }],
  [
    'hired__c',
    { complianceGroups: [], sensitivityLevel: 'Restricted', classification: 'Confidential' },
  ],
  ['card__c', { complianceGroups: ['PCI'], classification: 'PCI' }],
  ['notes__c', { complianceGroups: ['HIPAA'], classification: 'PHI' }],
  ['score__c', { complianceGroups: ['GDPR'], classification: 'PII' }],
]);

const names = (fields: ReadonlyArray<{ name: string }>) => fields.map((each) => each.name);

describe('what a replay masks of an object', () => {
  it('masks what the detector names and the org classifies, a date among them, and redacts the rest of the free text', () => {
    const plan = replayMaskingOf('Contact', CONTACT, CLASSIFIED, 'standard', new PIIDetector());

    expect(names(plan.fields)).toEqual(
      expect.arrayContaining(['LastName', 'Email', 'Badge__c', 'Hired__c', 'Card__c', 'Notes__c']),
    );
    expect(names(plan.fields)).not.toContain('Score__c');
    expect(names(plan.fields)).not.toContain('AccountId');
    expect(names(plan.fields)).not.toContain('MailingCity');
    expect(plan.classified).toEqual(['Badge__c', 'Hired__c', 'Card__c', 'Notes__c']);
    // Card data takes the method of financial data: the class goes with the field.
    expect(plan.fields.find((each) => each.name === 'Card__c')?.classification).toBe('PCI');
    expect(plan.fields.find((each) => each.name === 'LastName')).toEqual({
      name: 'LastName',
      type: 'string',
      length: 80,
    });
    // The free text the org classifies is masked as its class says; the rest is redacted.
    expect(plan.redacted).toEqual(['Description']);
  });

  it('masks by the detector alone when the classification was not read', () => {
    const plan = replayMaskingOf('Contact', CONTACT, new Map(), 'standard', new PIIDetector());
    expect(plan.classified).toEqual([]);
    expect(names(plan.fields)).not.toContain('Badge__c');
    expect(plan.redacted).toEqual(['Description', 'Notes__c']);
  });

  it('adds what the mode everything covers, and its free text among the fields it redacts itself', () => {
    const plan = replayMaskingOf('Contact', CONTACT, CLASSIFIED, 'everything', new PIIDetector());

    expect(names(plan.fields)).toEqual(
      expect.arrayContaining(['FirstName', 'MailingCity', 'Description', 'Badge__c']),
    );
    expect(plan.redacted).toEqual(['Description', 'Notes__c']);
    expect(names(plan.fields)).not.toContain('Score__c');
  });
});
