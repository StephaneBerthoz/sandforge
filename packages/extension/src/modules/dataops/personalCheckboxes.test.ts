import { describe, expect, it } from 'vitest';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { choicesLeftLine, personalCheckboxesOf, untickedCheckbox } from './personalCheckboxes.js';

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

  it('says so too of a refusal in other words, and of a consent or an objection the org alone names', () => {
    const chosen = [
      box('Refus_Contact__c', "Refuse d'être contacté"),
      box('Opposition_Demarchage__c', 'Opposition au démarchage'),
      box('Consent_Withdrawn__c'),
      box('ShouldForget', 'Forget this Individual'),
      box('Marketing_Consent__c'),
      box('Flag_6__c', 'Einwilligung Newsletter'),
    ];
    const classified = new Map(
      [...chosen, box('Has_Allergy__c')].map((f) => [
        f.name.toLowerCase(),
        { classification: gdpr },
      ]),
    );
    const read = personalCheckboxesOf('Contact', [...chosen, box('Has_Allergy__c')], classified);
    expect(read.filter((c) => c.optOut).map((c) => c.field)).toEqual(chosen);
    expect(read.filter((c) => !c.optOut).map((c) => c.field.name)).toEqual(['Has_Allergy__c']);
    // What someone is, named by the detector, is unticked with the consent it was given for.
    expect(personalCheckboxesOf('Contact', [box('Religion_Consent__c')])[0].optOut).toBe(false);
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

  it('reads a word that means something else as often beside someone’s name alone', () => {
    const beside = (...fields: Array<{ name: string; type: string }>): string[] =>
      personalCheckboxesOf('Object__c', [box('Behinderung__c'), ...fields]).map(
        (c) => c.field.name,
      );
    expect(beside()).toEqual([]);
    expect(beside({ name: 'Baustelle__c', type: 'string' })).toEqual([]);
    expect(beside({ name: 'Nachname__c', type: 'string' })).toEqual(['Behinderung__c']);
    expect(untickedCheckbox(box('Behinderung__c'), false)).toBeUndefined();
    expect(untickedCheckbox(box('Behinderung__c'), true)?.classification).toBe('PHI');
  });
});

describe('choicesLeftLine', () => {
  it('names the checkboxes left and says why, and nothing when none was', () => {
    expect(choicesLeftLine([])).toEqual([]);
    expect(choicesLeftLine(['Contact.DoNotCall'])).toEqual([
      'left as it is: Contact.DoNotCall, which says what the person chose (an opt-out, a refusal ' +
        'or a consent): unticked, the record would say they chose otherwise',
    ]);
    expect(choicesLeftLine(['Contact.DoNotCall', 'Lead.Refus__c'])[0]).toMatch(
      /^left as they are: Contact\.DoNotCall, Lead\.Refus__c, which say /,
    );
  });
});

describe('untickedCheckbox', () => {
  it('names what the mode everything unticks: neither an opt-out, a mere check nor another type', () => {
    expect(untickedCheckbox(box('Has_Disability__c'), false)?.classification).toBe('PHI');
    expect(untickedCheckbox(box('Flag_3__c', 'Declared disability'), false)?.classification).toBe(
      'PHI',
    );
    for (const field of [
      box('Opt_Out_Of_Ethnicity_Survey__c'),
      box('HasOptedOutOfEmail', 'Email Opt Out'),
      box('Passport_Verified__c', 'Passport Verified'),
      { name: 'Has_Disability__c', label: 'Disability', type: 'picklist' },
    ]) {
      expect(untickedCheckbox(field, true), `${field.name} ${field.type}`).toBeUndefined();
    }
  });
});
