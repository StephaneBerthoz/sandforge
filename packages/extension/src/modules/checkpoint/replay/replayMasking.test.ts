import { describe, expect, it } from 'vitest';
import type { OrgFieldClassification } from '@sandforge/shared';

import { PIIDetector, personalFieldsByApiName } from '../../../core/precheck/PIIDetector.js';
import { COMPUTED_NUMBERS, LOOK_ALIKES, PERSONAL_NUMBERS } from '../../../test/numberFields.js';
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

  it('masks a date, a list and a number the detector names, as a clone does, in either mode, and leaves the others', () => {
    const fields = [
      field('Birthdate', 'date'),
      field('Date_Of_Birth__c', 'datetime'),
      field('Gender__c', 'picklist'),
      field('Ethnicity__c', 'multipicklist'),
      field('Disability_Rate__c', 'double'),
      field('Hired__c', 'date'),
      field('Level__c', 'picklist'),
      field('Phone_Type__c', 'picklist'),
      field('Children__c', 'double'),
      field('Patient__c', 'reference'),
      field('Best_Time_To_Call__c', 'time'),
    ];
    for (const mode of ['standard', 'everything'] as const) {
      const plan = replayMaskingOf('Contact', fields, new Map(), mode, new PIIDetector());
      expect(names(plan.fields), mode).toEqual([
        'Birthdate',
        'Date_Of_Birth__c',
        'Gender__c',
        'Ethnicity__c',
        'Disability_Rate__c',
      ]);
    }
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

  it('masks in the mode everything a part of an address its compound alone names, and carries the compound', () => {
    const plan = replayMaskingOf(
      'Contact',
      [
        field('DropTown', 'string', { compoundFieldName: 'DropAddress' }),
        field('Home__City__s', 'string', { compoundFieldName: 'Home__c' }),
        field('Town', 'string'),
      ],
      new Map(),
      'everything',
      new PIIDetector(),
    );

    expect(plan.fields).toEqual([
      { name: 'DropTown', type: 'string', compoundFieldName: 'DropAddress' },
      { name: 'Home__City__s', type: 'string', compoundFieldName: 'Home__c' },
    ]);
  });

  it('reads what an object is of in all of its fields, and masks those its records hold alone', () => {
    const fields = [
      field('Name', 'string', { length: 80 }),
      field('Birthdate__c', 'date'),
      field('Notes__c', 'textarea', { length: 32_000 }),
      field('Code__c', 'string', { length: 20, externalId: true }),
      field('Label__c', 'string', { length: 20 }),
      field('Has_Disability__c', 'boolean'),
      field('Email_Opt_Out__c', 'boolean'),
    ];
    const planOf = (mode: 'standard' | 'everything', ...held: string[]) =>
      replayMaskingOf(
        'Tenant__c',
        fields,
        new Map([
          ['birthdate__c', { complianceGroups: ['GDPR'], classification: 'PII' }],
          ['email_opt_out__c', { complianceGroups: ['GDPR'], classification: 'PII' }],
        ]),
        mode,
        new PIIDetector(),
        new Set(held),
      );

    // No tenant has a birthdate: the object is one of people all the same.
    const plan = planOf('everything', 'Name', 'Label__c');
    expect(plan.fields).toEqual([
      { name: 'Name', type: 'string', length: 80, namePart: 'wholeName' },
    ]);
    expect(plan.ofPeople).toBe(true);
    expect(names(plan.texts)).toEqual(['Label__c']);
    expect([plan.classified, plan.redacted, plan.keys, plan.optOuts]).toEqual([[], [], [], []]);
    expect(planOf('everything', 'Birthdate__c').ofPeople).toBe(false);
    expect(planOf('standard', 'Name')).toMatchObject({ fields: [], redacted: [] });
    expect(planOf('everything', ...fields.map(({ name }) => name)).optOuts).toEqual([
      'Email_Opt_Out__c',
    ]);
  });

  it('takes in the mode everything the Name of an object whose own fields say its records are people, and says so', () => {
    const planOf = (object: string, mode: 'standard' | 'everything', name = {}) =>
      replayMaskingOf(
        object,
        [field('Name', 'string', { length: 80, ...name }), field('DOB__c', 'date')],
        new Map(),
        mode,
        new PIIDetector(),
      );

    const patient = planOf('Patient__c', 'everything');
    expect([names(patient.fields), patient.ofPeople]).toEqual([['Name', 'DOB__c'], true]);
    expect(patient.fields[0]).toMatchObject({ name: 'Name', namePart: 'wholeName' });
    // The org numbers it, the mode does not read it, or the object is no one.
    expect(planOf('Patient__c', 'everything', { createable: false }).ofPeople).toBe(false);
    expect(planOf('Patient__c', 'standard').ofPeople).toBe(false);
    const pet = planOf('Pet__c', 'everything');
    expect([names(pet.texts), pet.ofPeople]).toEqual([['Name'], false]);
  });

  it('unticks in the mode everything a checkbox that says something of a person, one the org classifies among them, and never an opt-out', () => {
    const boxes = [
      field('Has_Disability__c', 'boolean'),
      field('Flag_3__c', 'boolean', { label: 'Union membership' }),
      field('Flag_9__c', 'boolean'),
      field('Religion_Opt_Out__c', 'boolean'),
      field('Refus_Contact__c', 'boolean', { label: "Refuse d'être contacté" }),
      field('Active__c', 'boolean'),
    ];
    const gdpr: OrgFieldClassification = { complianceGroups: ['GDPR'], classification: 'PII' };
    const classified = new Map([
      ['flag_9__c', gdpr],
      ['religion_opt_out__c', gdpr],
      ['refus_contact__c', gdpr],
    ]);
    const plan = replayMaskingOf('Contact', boxes, classified, 'everything', new PIIDetector());
    expect(names(plan.fields)).toEqual(['Has_Disability__c', 'Flag_3__c', 'Flag_9__c']);
    expect(plan.classified).toEqual(['Flag_9__c']);
    // Left as the checkpoint holds them, and named.
    expect(plan.optOuts).toEqual(['Religion_Opt_Out__c', 'Refus_Contact__c']);

    // The mode standard unticks none, and says so of none in particular.
    const standard = replayMaskingOf('Contact', boxes, classified, 'standard', new PIIDetector());
    expect(standard.fields).toEqual([]);
    expect(standard.optOuts).toEqual([]);
  });

  it('reads in the mode everything the texts of one line no rule names, the keys of the other org apart, and none in standard', () => {
    const fields = [
      field('LastName', 'string'),
      field('Badge__c', 'string', { length: 40 }),
      field('Topic__c', 'combobox'),
      field('Legacy_Id__c', 'string', { length: 40, externalId: true }),
      field('Crm_Key__c', 'string', { unique: true }),
      field('Level__c', 'picklist'),
      field('Computed__c', 'string', { createable: false, updateable: false }),
    ];
    const plan = replayMaskingOf('Contact', fields, new Map(), 'everything', new PIIDetector());

    expect(plan.fields.map(({ name }) => name)).toEqual(['LastName']);
    expect(plan.texts).toEqual([
      { name: 'Badge__c', type: 'string', length: 40 },
      { name: 'Topic__c', type: 'combobox' },
    ]);
    expect(plan.keys).toEqual([
      { name: 'Legacy_Id__c', type: 'string', length: 40 },
      { name: 'Crm_Key__c', type: 'string' },
    ]);

    // One the org classifies is masked whole, as any other field it classifies.
    const classified = new Map([
      ['legacy_id__c', { complianceGroups: ['GDPR'], classification: 'PII' as const }],
    ]);
    const ruled = replayMaskingOf('Contact', fields, classified, 'everything', new PIIDetector());
    expect(ruled.fields.map(({ name }) => name)).toEqual(['LastName', 'Legacy_Id__c']);
    expect(ruled.keys.map(({ name }) => name)).toEqual(['Crm_Key__c']);

    const standard = replayMaskingOf('Contact', fields, new Map(), 'standard', new PIIDetector());
    expect([standard.texts, standard.keys]).toEqual([[], []]);
  });

  it('masks in the mode everything a person’s number held as a number, with the digits it takes, and nothing that counts', () => {
    const fields = [...PERSONAL_NUMBERS, ...LOOK_ALIKES, ...COMPUTED_NUMBERS];
    const planned = (mode: 'standard' | 'everything') =>
      replayMaskingOf('Contact', fields, new Map(), mode, new PIIDetector()).fields;

    expect(names(planned('everything'))).toEqual(names(PERSONAL_NUMBERS));
    expect(planned('everything')[0]).toMatchObject({
      name: 'Mobile__c',
      type: 'double',
      precision: 18,
      scale: 0,
    });
    // The mode standard empties those a clone does, which the detector names, and no other.
    expect(names(planned('standard'))).toEqual(
      personalFieldsByApiName(new PIIDetector(), PERSONAL_NUMBERS),
    );
    expect(names(planned('standard'))).not.toContain('Mobile__c');
  });

  it('says which of the fields it masks the other org requires', () => {
    const plan = replayMaskingOf(
      'Contact',
      [
        field('Birth_Date__c', 'date', { nillable: false }),
        field('Birthdate', 'date', { nillable: true }),
      ],
      new Map(),
      'everything',
      new PIIDetector(),
    );

    expect(plan.fields).toEqual([
      { name: 'Birth_Date__c', type: 'date', required: true },
      { name: 'Birthdate', type: 'date' },
    ]);
  });

  it('masks a personal field the other org holds unique, told to the detector, and says it is unique', () => {
    const detector = new PIIDetector();
    const told: unknown[] = [];
    const spied = Object.assign(Object.create(detector) as PIIDetector, {
      detectPII: (...args: Parameters<PIIDetector['detectPII']>) => {
        told.push(args[1]);
        return detector.detectPII(...args);
      },
    });

    const plan = replayMaskingOf(
      'Contact',
      [
        field('Customer_SSN__c', 'string', { length: 11, unique: true }),
        field('LastName', 'string'),
      ],
      new Map(),
      'standard',
      spied,
    );

    expect(told[0]).toEqual([
      expect.objectContaining({ apiName: 'Customer_SSN__c', unique: true }),
      expect.not.objectContaining({ unique: true }),
    ]);
    // Set aside by the detector told it is a key, masked all the same, by a
    // pseudonym of its own per value: the field goes to the anonymizer unique.
    expect(plan.fields).toEqual([
      { name: 'Customer_SSN__c', type: 'string', length: 11, unique: true },
      { name: 'LastName', type: 'string' },
    ]);
  });
});
