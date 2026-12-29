import { describe, expect, it } from 'vitest';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { personalCheckboxesOf, untickedCheckbox } from './personalCheckboxes.js';

/** A checkbox of a describe, its label its API name unless told otherwise. */
const box = (name: string, label = name): { name: string; label: string; type: string } => ({
  name,
  label,
  type: 'boolean',
});

const gdpr = { complianceGroups: ['GDPR'], classification: 'PII' as const };

describe('personalCheckboxesOf', () => {
  it('names a checkbox by its API name, by what its label says someone is, or by the org, and leaves a mere check', () => {
    const fields = [
      box('Has_Disability__c'),
      box('Flag_3__c', 'Union membership'),
      box('Flag_9__c', 'Reviewed'),
      // Checks made of a passport and an address, which hold neither.
      box('Passport_Verified__c', 'Passport Verified'),
      box('Email_Verified__c', 'Email Verified'),
      box('Health_Check_Done__c', 'Health Check Done'),
      box('Active__c', 'Active'),
      // What someone is, in another type than a checkbox.
      { name: 'Religion__c', label: 'Religion', type: 'picklist' },
    ];
    const classified = new Map([
      ['flag_9__c', { classification: gdpr }],
      ['religion__c', { classification: gdpr }],
    ]);
    expect(
      personalCheckboxesOf('Contact', fields, classified).map((c) => [
        c.field.name,
        c.classification,
        c.detection?.pattern,
        c.optOut,
      ]),
    ).toEqual([
      ['Has_Disability__c', 'PHI', 'disability', false],
      ['Flag_3__c', 'Confidential', 'union_membership', false],
      ['Flag_9__c', 'PII', undefined, false],
    ]);
  });

  it('says of an opt-out that it is one, by its name or by its label, whoever names it', () => {
    const fields = [
      box('Religion_Opt_Out__c'),
      box('Flag_4__c', 'Nationality survey opt-out'),
      box('Flag_5__c', 'Do not contact'),
    ];
    const classified = new Map([['flag_5__c', { classification: gdpr }]]);
    expect(
      personalCheckboxesOf('Contact', fields, classified).map((c) => [c.field.name, c.optOut]),
    ).toEqual([
      ['Religion_Opt_Out__c', true],
      ['Flag_4__c', true],
      ['Flag_5__c', true],
    ]);
  });

  it('reads the API name alone of a describe kept without labels, and any detector it is given', () => {
    const bare = [
      { name: 'Has_Disability__c', type: 'boolean' },
      { name: 'Flag_3__c', type: 'boolean' },
    ];
    expect(
      personalCheckboxesOf('Contact', bare, undefined, new PIIDetector()).map((c) => c.field),
    ).toEqual([bare[0]]);
    expect(personalCheckboxesOf('Contact', [{ name: 'Name', type: 'string' }])).toEqual([]);
  });
});

describe('untickedCheckbox', () => {
  it('names what the mode everything unticks: neither an opt-out, a mere check nor another type', () => {
    expect(untickedCheckbox(box('Has_Disability__c'))?.classification).toBe('PHI');
    expect(untickedCheckbox(box('Flag_3__c', 'Declared disability'))?.classification).toBe('PHI');
    for (const field of [
      box('Opt_Out_Of_Ethnicity_Survey__c'),
      box('HasOptedOutOfEmail', 'Email Opt Out'),
      box('Passport_Verified__c', 'Passport Verified'),
      { name: 'Has_Disability__c', label: 'Disability', type: 'picklist' },
    ]) {
      expect(untickedCheckbox(field), `${field.name} ${field.type}`).toBeUndefined();
    }
  });
});
