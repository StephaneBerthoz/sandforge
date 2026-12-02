import { describe, expect, it } from 'vitest';

import {
  NON_SENSITIVE_LEVELS,
  classOfOrgClassification,
  classifiedFieldsOf,
  holdsPersonAccountFields,
  orgClassificationOf,
  personContactFieldOf,
} from './fieldClassification.js';
import type { FieldDefinitionFacts, ObjectFieldDefinitions } from './fieldDefinitions.js';

/** What `readFieldDefinitions` says of some fields of one object. */
function definitionsOf(...facts: Array<Partial<FieldDefinitionFacts> & { name: string }>) {
  const fields = new Map<string, FieldDefinitionFacts>();
  for (const f of facts) {
    fields.set(f.name.toLowerCase(), {
      complianceGroups: [],
      historyTracked: false,
      ...f,
    });
  }
  return { fields } satisfies ObjectFieldDefinitions;
}

describe('classOfOrgClassification', () => {
  it('gives PHI to HIPAA, PCI to PCI, and PII to the groups about a person', () => {
    expect(classOfOrgClassification({ complianceGroups: ['HIPAA'] })).toBe('PHI');
    expect(classOfOrgClassification({ complianceGroups: ['PCI'] })).toBe('PCI');
    for (const group of ['GDPR', 'CCPA', 'PII', 'COPPA', 'PersonalInfo']) {
      expect(classOfOrgClassification({ complianceGroups: [group] })).toBe('PII');
    }
  });

  it('reads the groups whatever their case and order, health data winning over card and personal data', () => {
    expect(classOfOrgClassification({ complianceGroups: ['PII', 'GDPR'] })).toBe('PII');
    expect(classOfOrgClassification({ complianceGroups: ['gdpr', 'pci'] })).toBe('PCI');
    expect(classOfOrgClassification({ complianceGroups: ['PCI', 'GDPR', 'HIPAA'] })).toBe('PHI');
  });

  it('takes a group it has never heard of for personal data', () => {
    expect(classOfOrgClassification({ complianceGroups: ['LGPD'] })).toBe('PII');
  });

  it('gives Confidential to a sensitive level in no group, nothing to Public or Internal', () => {
    expect(
      classOfOrgClassification({ complianceGroups: [], securityClassification: 'Restricted' }),
    ).toBe('Confidential');
    expect(
      classOfOrgClassification({ complianceGroups: [], securityClassification: 'MissionCritical' }),
    ).toBe('Confidential');
    for (const level of NON_SENSITIVE_LEVELS) {
      expect(
        classOfOrgClassification({ complianceGroups: [], securityClassification: level }),
      ).toBeUndefined();
    }
    expect(
      classOfOrgClassification({ complianceGroups: [], securityClassification: 'public' }),
    ).toBeUndefined();
  });

  it('counts a level an admin added as sensitive', () => {
    expect(
      classOfOrgClassification({ complianceGroups: [], securityClassification: 'Board Only' }),
    ).toBe('Confidential');
  });

  it('designates nothing for a field in no group and with no level', () => {
    expect(classOfOrgClassification({ complianceGroups: [] })).toBeUndefined();
  });

  it('lets a group decide the class even beside a harmless level', () => {
    expect(
      classOfOrgClassification({ complianceGroups: ['GDPR'], securityClassification: 'Public' }),
    ).toBe('PII');
  });
});

describe('orgClassificationOf', () => {
  it('keeps the groups and the level as the org writes them, with their class', () => {
    expect(
      orgClassificationOf({
        complianceGroups: ['PII', 'GDPR'],
        securityClassification: 'Restricted',
      }),
    ).toEqual({
      complianceGroups: ['PII', 'GDPR'],
      sensitivityLevel: 'Restricted',
      classification: 'PII',
    });
    expect(orgClassificationOf({ complianceGroups: [] })).toBeUndefined();
  });
});

describe('personContactFieldOf', () => {
  it('names the Contact field a person account field stands for', () => {
    expect(personContactFieldOf('Reference__pc')).toBe('Reference__c');
    expect(personContactFieldOf('PersonEmail')).toBe('Email');
    expect(personContactFieldOf('PersonMailingStreet')).toBe('MailingStreet');
  });

  it('names none for a field of Account that is its own', () => {
    expect(personContactFieldOf('Name')).toBeUndefined();
    expect(personContactFieldOf('Personnel_Count__c')).toBeUndefined();
    expect(personContactFieldOf('PersonX__c')).toBeUndefined();
  });
});

describe('holdsPersonAccountFields', () => {
  it('tells an Account with person account fields from one without', () => {
    expect(holdsPersonAccountFields(definitionsOf({ name: 'Name' }, { name: 'PersonEmail' }))).toBe(
      true,
    );
    expect(holdsPersonAccountFields(definitionsOf({ name: 'Name' }, { name: 'Phone' }))).toBe(
      false,
    );
  });
});

describe('classifiedFieldsOf', () => {
  it('lists the fields the org classifies as personal, and only those', () => {
    const classified = classifiedFieldsOf(
      'Contact',
      definitionsOf(
        { name: 'Reference__c', complianceGroups: ['GDPR'] },
        { name: 'Department', securityClassification: 'Restricted' },
        { name: 'Title', securityClassification: 'Internal' },
        { name: 'Description' },
      ),
    );
    expect([...classified.keys()]).toEqual(['reference__c', 'department']);
    expect(classified.get('reference__c')).toEqual({
      name: 'Reference__c',
      classification: { complianceGroups: ['GDPR'], classification: 'PII' },
    });
    expect(classified.get('department')?.classification).toEqual({
      complianceGroups: [],
      sensitivityLevel: 'Restricted',
      classification: 'Confidential',
    });
  });

  it("gives a person account's fields of Account the classification of the Contact field they stand for", () => {
    const account = definitionsOf(
      { name: 'Name' },
      { name: 'PersonEmail' },
      { name: 'PersonDepartment' },
      { name: 'Reference__pc' },
    );
    const contact = definitionsOf(
      { name: 'Email', complianceGroups: ['PII', 'GDPR'], securityClassification: 'Restricted' },
      { name: 'Department', securityClassification: 'Confidential' },
      { name: 'Reference__c', complianceGroups: ['GDPR'] },
    );
    const classified = classifiedFieldsOf('Account', account, contact);
    expect([...classified.keys()]).toEqual(['personemail', 'persondepartment', 'reference__pc']);
    expect(classified.get('personemail')).toEqual({
      name: 'PersonEmail',
      classification: {
        complianceGroups: ['PII', 'GDPR'],
        sensitivityLevel: 'Restricted',
        classification: 'PII',
      },
    });
    expect(classified.get('reference__pc')?.classification.complianceGroups).toEqual(['GDPR']);
  });

  it("keeps a person account field's own groups beside Contact's", () => {
    const classified = classifiedFieldsOf(
      'Account',
      definitionsOf({ name: 'PersonEmail', complianceGroups: ['CCPA'] }),
      definitionsOf({ name: 'Email', complianceGroups: ['GDPR', 'ccpa'] }),
    );
    expect(classified.get('personemail')?.classification.complianceGroups).toEqual([
      'CCPA',
      'GDPR',
    ]);
  });

  it('reads no counterpart on an object other than Account', () => {
    const classified = classifiedFieldsOf(
      'Lead',
      definitionsOf({ name: 'PersonEmail' }),
      definitionsOf({ name: 'Email', complianceGroups: ['GDPR'] }),
    );
    expect(classified.size).toBe(0);
  });
});
