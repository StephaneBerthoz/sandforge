import { describe, it, expect } from 'vitest';
import type { AutopilotAnonymizationRule, PIIFieldDetection } from '@sandforge/shared';
import { PIIDetector } from '../../core/precheck/PIIDetector';
import { ComplianceEngine } from './ComplianceEngine';
import { SmartAnonymizer } from './SmartAnonymizer';
import type { FieldDescribeResult, ObjectDescribeResult } from './SchemaScanner';
import {
  classificationLines,
  detectPersonalFields,
  personalDataNotCovered,
  withAiDetections,
  withClassificationRefusals,
} from './personalFields';
import type { OrgClassificationRead } from '../../core/precheck/readOrgClassification';

/** A field as a describe gives it. */
function field(name: string, type: string, extra: Partial<FieldDescribeResult> = {}) {
  return {
    name,
    label: name,
    type,
    nillable: true,
    createable: true,
    updateable: true,
    unique: false,
    externalId: false,
    referenceTo: [],
    relationshipName: null,
    defaultValue: null,
    ...extra,
  } satisfies FieldDescribeResult;
}

/** A contact as a describe gives it: names, contact points, stamps. */
const CONTACT: ObjectDescribeResult = {
  name: 'Contact',
  label: 'Contact',
  custom: false,
  keyPrefix: '003',
  recordTypeInfos: [],
  fields: [
    field('Id', 'id', { createable: false, updateable: false }),
    field('FirstName', 'string'),
    field('LastName', 'string'),
    field('Email', 'email'),
    field('Phone', 'phone'),
    field('MobilePhone', 'phone'),
    field('Title', 'string'),
    field('SMS_Number__c', 'string'),
    field('LastModifiedDate', 'datetime', { createable: false, updateable: false }),
    field('Name', 'string', { createable: false, updateable: false }),
  ],
};

/** The rules a framework gives the detector's findings, as the plan builds them. */
function rulesFor(framework: 'gdpr' | 'none'): AutopilotAnonymizationRule[] {
  const engine = new ComplianceEngine();
  const detected =
    framework === 'none'
      ? []
      : detectPersonalFields(new PIIDetector(), new Map([['Contact', CONTACT]]));
  return engine.generateRules(engine.buildProfile(framework, detected));
}

describe('detectPersonalFields', () => {
  it("names a contact's gender and a custom marital status, and a GDPR run empties them", () => {
    const contact: ObjectDescribeResult = {
      ...CONTACT,
      fields: [
        ...CONTACT.fields,
        field('GenderIdentity', 'picklist'),
        field('MaritalStatus__c', 'picklist'),
        field('Religion__c', 'picklist'),
      ],
    };
    const detected = detectPersonalFields(new PIIDetector(), new Map([['Contact', contact]]));
    const engine = new ComplianceEngine();
    const rules = engine.generateRules(engine.buildProfile('gdpr', detected));
    const records = [
      {
        Id: '003xx000001',
        GenderIdentity: 'Female',
        MaritalStatus__c: 'Married',
        Religion__c: 'None',
      },
    ];

    new SmartAnonymizer(undefined, 'gdpr-salt').anonymize(records, rules, 'Contact');

    expect(
      Object.fromEntries(
        detected
          .filter((d) => d.fieldType === 'picklist')
          .map((d) => [d.fieldApiName, d.piiCategory]),
      ),
    ).toEqual({ GenderIdentity: 'PII', MaritalStatus__c: 'PII', Religion__c: 'SENSITIVE' });
    // A made-up value would be refused by the picklist, and the contact with it.
    expect(records[0]).toEqual({
      Id: '003xx000001',
      GenderIdentity: null,
      MaritalStatus__c: null,
      Religion__c: null,
    });
  });

  it("names a contact's names, email and phones, and a text field named for a phone", () => {
    const detected = detectPersonalFields(new PIIDetector(), new Map([['Contact', CONTACT]]));

    expect(detected.map((d) => d.fieldApiName).sort()).toEqual([
      'Email',
      'FirstName',
      'LastName',
      'MobilePhone',
      'Phone',
      'SMS_Number__c',
    ]);
    expect(detected.every((d) => d.piiCategory === 'PII' && d.objectApiName === 'Contact')).toBe(
      true,
    );
  });

  it('leaves out what no insert sets: the composed name, the stamps', () => {
    const detected = detectPersonalFields(new PIIDetector(), new Map([['Contact', CONTACT]]));

    expect(detected.map((d) => d.fieldApiName)).not.toContain('Name');
    expect(detected.map((d) => d.fieldApiName)).not.toContain('LastModifiedDate');
  });
});

describe('with the org classification', () => {
  /** Contact's Title in GDPR, Department-less, a stamp classified too; Lead refused. */
  const read: OrgClassificationRead = {
    requests: 2,
    objects: new Map([
      [
        'Contact',
        {
          fields: new Map([
            [
              'title',
              {
                name: 'Title',
                classification: { complianceGroups: ['GDPR'], classification: 'PII' },
              },
            ],
            [
              'email',
              {
                name: 'Email',
                classification: { complianceGroups: ['HIPAA'], classification: 'PHI' },
              },
            ],
            [
              'lastmodifieddate',
              {
                name: 'LastModifiedDate',
                classification: {
                  complianceGroups: [],
                  sensitivityLevel: 'Restricted',
                  classification: 'Confidential',
                },
              },
            ],
          ]),
        },
      ],
      ['Lead', { fields: new Map(), refused: 'INSUFFICIENT_ACCESS' }],
    ]),
  };

  it('adds a field only the org classifies, with the method its class suggests', () => {
    const detected = detectPersonalFields(
      new PIIDetector(),
      new Map([['Contact', CONTACT]]),
      read.objects,
    );
    const title = detected.find((d) => d.fieldApiName === 'Title');
    expect(title).toMatchObject({
      piiCategory: 'PII',
      detectionMethod: 'org_classification',
      suggestedMethod: 'fake',
    });
    // The detector named it already: its finding stands.
    expect(detected.find((d) => d.fieldApiName === 'Email')?.detectionMethod).not.toBe(
      'org_classification',
    );
    // No insert sets a stamp, whatever the org says of it.
    expect(detected.map((d) => d.fieldApiName)).not.toContain('LastModifiedDate');
  });

  it('marks the rule of such a field, and the plan counts it', () => {
    const engine = new ComplianceEngine();
    const detected = detectPersonalFields(
      new PIIDetector(),
      new Map([['Contact', CONTACT]]),
      read.objects,
    );
    const rules = engine.generateRules(engine.buildProfile('gdpr', detected));
    expect(rules.find((r) => r.fieldApiName === 'Title')?.orgClassified).toBe(true);
    expect(rules.find((r) => r.fieldApiName === 'Email')?.orgClassified).toBeUndefined();
    expect(engine.buildSummary(rules).orgClassification).toEqual({ fields: 1, refused: [] });
  });

  it('says the objects whose classification the org refused', () => {
    const engine = new ComplianceEngine();
    const plan = { anonymizationSummary: engine.buildSummary([]) };
    expect(withClassificationRefusals(plan, read).anonymizationSummary.orgClassification).toEqual({
      fields: 0,
      refused: [{ objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' }],
    });
    expect(withClassificationRefusals(plan, undefined)).toBe(plan);
  });

  it('names the classified fields the source user cannot see: not read, not copied', () => {
    const hiddenRead: OrgClassificationRead = {
      requests: 1,
      objects: new Map([
        [
          'Contact',
          {
            fields: new Map([
              [
                'secret__c',
                {
                  name: 'Secret__c',
                  classification: { complianceGroups: ['GDPR'], classification: 'PII' },
                },
              ],
            ]),
          },
        ],
      ]),
    };
    const describes = new Map([['Contact', CONTACT]]);
    const engine = new ComplianceEngine();
    const plan = { anonymizationSummary: engine.buildSummary([]) };
    expect(
      withClassificationRefusals(plan, hiddenRead, describes).anonymizationSummary
        .orgClassification,
    ).toEqual({
      fields: 0,
      refused: [],
      hidden: [{ objectApiName: 'Contact', fieldApiName: 'Secret__c' }],
    });
    expect(classificationLines(hiddenRead, [], describes)).toContain(
      '  Contact.Secret__c: GDPR — classified by the org, hidden from you: not read, not copied. ' +
        'Grant Read on the field (field-level security) to copy it anonymized.',
    );
  });

  it('prints the fields only the classification names, the requests and the refusals', () => {
    const detected = detectPersonalFields(
      new PIIDetector(),
      new Map([['Contact', CONTACT]]),
      read.objects,
    );
    expect(classificationLines(read, detected)).toEqual([
      "classification: 1 field(s) only the source org's classification names, anonymized with the rest (2 Tooling request(s))",
      '  Contact.Title: GDPR',
      '  Lead: classification not read, its fields stand as the detector names them: INSUFFICIENT_ACCESS',
    ]);
  });
});

describe('the rules a framework gives them', () => {
  it('fakes the names, email and phones of a contact under GDPR', () => {
    // Run for real with --compliance gdpr, the plan counted no personal field
    // at all: the profile's detections came from an AI scan nobody ran.
    const rules = rulesFor('gdpr');

    expect(rules.map((r) => [r.fieldApiName, r.method]).sort()).toEqual([
      ['Email', 'fake'],
      ['FirstName', 'fake'],
      ['LastName', 'fake'],
      ['MobilePhone', 'fake'],
      ['Phone', 'fake'],
      ['SMS_Number__c', 'fake'],
    ]);
  });

  it('gives none under no framework', () => {
    expect(rulesFor('none')).toEqual([]);
  });
});

describe('withAiDetections', () => {
  const detection = (fieldApiName: string, method: PIIFieldDetection['detectionMethod']) =>
    ({
      objectApiName: 'Contact',
      fieldApiName,
      fieldLabel: fieldApiName,
      fieldType: 'string',
      piiCategory: 'PII',
      detectionMethod: method,
      confidence: 0.8,
      suggestedMethod: 'fake',
    }) satisfies PIIFieldDetection;

  it("keeps the detector's finding of a field the scan names too, and adds the scan's others", () => {
    expect(
      withAiDetections(
        [detection('Email', 'field_name')],
        [detection('Email', 'ai'), detection('Notes__c', 'ai')],
      ),
    ).toEqual([detection('Email', 'field_name'), detection('Notes__c', 'ai')]);
  });

  it('keeps every finding of the detector when the scan names none', () => {
    expect(withAiDetections([detection('Email', 'field_name')], [])).toEqual([
      detection('Email', 'field_name'),
    ]);
  });
});

describe('personalDataNotCovered', () => {
  const rule = (objectApiName: string, fieldApiName: string): AutopilotAnonymizationRule => ({
    objectApiName,
    fieldApiName,
    method: 'fake',
    piiCategory: 'PII',
    aiConfidence: 0.9,
    userOverridden: false,
  });

  it('names what a framework expects of a contact or a lead and finds no rule for', () => {
    expect(
      personalDataNotCovered(
        'gdpr',
        ['Lead', 'Contact', 'Account'],
        [rule('Contact', 'FirstName'), rule('Contact', 'Email'), rule('Contact', 'MobilePhone')],
      ),
    ).toEqual([{ objectApiName: 'Lead', missing: ['name', 'email', 'phone'] }]);
  });

  it('says nothing under no framework', () => {
    expect(personalDataNotCovered('none', ['Contact', 'Lead'], [])).toEqual([]);
  });

  it("says nothing of a contact the detector's rules cover", () => {
    expect(personalDataNotCovered('gdpr', ['Contact'], rulesFor('gdpr'))).toEqual([]);
  });
});

describe('every personal field, the mode everything', () => {
  const ACCOUNT: ObjectDescribeResult = {
    name: 'Account',
    label: 'Account',
    custom: false,
    keyPrefix: '001',
    recordTypeInfos: [],
    fields: [
      field('Id', 'id', { createable: false, updateable: false }),
      field('Name', 'string', { nillable: false }),
      field('BillingCity', 'string'),
      field('BillingPostalCode', 'string'),
      field('PersonBirthdate', 'date'),
      field('Birth_Date__c', 'date'),
      field('Spouse_Birth_Date__c', 'datetime'),
      field('Description', 'textarea'),
      field('AnnualRevenue', 'currency'),
      field('ParentId', 'reference', { referenceTo: ['Account'] }),
    ],
  };

  /** The birthdates of the fixture: the detector names each by the words of its API name. */
  const BIRTHDATES = ['PersonBirthdate', 'Birth_Date__c', 'Spouse_Birth_Date__c'];

  it('adds the names, the address and the long text the detector leaves, each with the product’s method', () => {
    const describes = new Map([['Account', ACCOUNT]]);
    const standard = detectPersonalFields(new PIIDetector(), describes);
    const everything = detectPersonalFields(new PIIDetector(), describes, undefined, true);

    const methods = Object.fromEntries(everything.map((d) => [d.fieldApiName, d.suggestedMethod]));
    for (const added of ['Name', 'BillingCity', 'Description']) {
      expect(standard.map((d) => d.fieldApiName)).not.toContain(added);
    }
    expect(methods).toMatchObject({
      Name: 'fake',
      BillingCity: 'fake',
      Description: 'redact',
    });
    // The anonymizer keeps no prefix of a value: a postal code is emptied.
    expect(methods.BillingPostalCode).toBe('nullify');
    expect(methods).not.toHaveProperty('AnnualRevenue');
    expect(methods).not.toHaveProperty('ParentId');
  });

  it('gives every field a rule under the framework every_personal_field, and none under none', () => {
    const engine = new ComplianceEngine();
    const detected = detectPersonalFields(
      new PIIDetector(),
      new Map([['Account', ACCOUNT]]),
      undefined,
      true,
    );
    const rules = engine.generateRules(engine.buildProfile('every_personal_field', detected));
    expect(rules.map((r) => r.fieldApiName)).toEqual(detected.map((d) => d.fieldApiName));
    expect(engine.generateRules(engine.buildProfile('none', detected))).toEqual([]);
  });

  it('empties a birthdate the detector names, in either mode and under every framework, rather than writing a made-up token into a date', () => {
    // The detector names a date by the words of its API name: the method its
    // category suggests for a person's data, or the one a framework requires
    // of it, made up `fake_…`, which no date takes, and the target refuses
    // the record with it.
    const describes = new Map([['Account', ACCOUNT]]);
    const runs = [
      ...(['gdpr', 'ccpa', 'hipaa', 'pci_dss', 'custom'] as const).map((framework) => ({
        framework,
        everything: false,
      })),
      { framework: 'every_personal_field' as const, everything: true },
    ];
    for (const { framework, everything } of runs) {
      const detected = detectPersonalFields(new PIIDetector(), describes, undefined, everything);
      const engine = new ComplianceEngine();
      const rules = engine.generateRules(engine.buildProfile(framework, detected));
      const records: Array<Record<string, unknown>> = [
        {
          Id: '001xx000001',
          PersonBirthdate: '1980-04-02',
          Birth_Date__c: '1980-04-02',
          Spouse_Birth_Date__c: '1982-07-14T09:00:00.000+0000',
        },
      ];
      new SmartAnonymizer(undefined, 'birth-salt').anonymize(records, rules, 'Account');
      expect(records[0], framework).toMatchObject({
        PersonBirthdate: null,
        Birth_Date__c: null,
        Spouse_Birth_Date__c: null,
      });
      // The plan says what the run does: emptied.
      const planned = Object.fromEntries(rules.map((r) => [r.fieldApiName, r.method]));
      const suggested = Object.fromEntries(
        detected.map((d) => [d.fieldApiName, d.suggestedMethod]),
      );
      for (const name of BIRTHDATES) {
        expect(planned[name], `${framework} ${name}`).toBe('nullify');
        expect(suggested[name], `${framework} ${name}`).toBe('nullify');
      }
    }
  });
});
