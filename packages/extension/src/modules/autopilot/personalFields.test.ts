import { describe, it, expect } from 'vitest';
import type {
  AutopilotAnonymizationRule,
  AutopilotGraph,
  ComplianceFrameworkType,
  PIIFieldDetection,
} from '@sandforge/shared';
import { PIIDetector } from '../../core/precheck/PIIDetector';
import { ComplianceEngine } from './ComplianceEngine';
import { SmartAnonymizer } from './SmartAnonymizer';
import type { FieldDescribeResult, ObjectDescribeResult } from './SchemaScanner';
import {
  classificationNotReadOf,
  classificationLines,
  copiedCheckboxesOf,
  detectPersonalFields,
  personalDataNotCovered,
  withAiDetections,
  withClassificationRefusals,
  withCopiedCheckboxes,
  withPersonalFields,
} from './personalFields';
import type { OrgClassificationRead } from '../../core/precheck/readOrgClassification';
import {
  COMPUTED_NUMBERS,
  IDENTITY_NUMBERS,
  LOOK_ALIKES,
  PERSONAL_NUMBERS,
  PHONE_NUMBERS,
  isFictional,
  numberField,
  rowOf,
  type NumberField,
} from '../../test/numberFields';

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

/*
 * A checkbox says something of a person when its name does, a disability
 * declared: a run asked to anonymize everything copied it ticked, and the plan
 * of no framework said so.
 */
describe('the checkboxes that say something of a person', () => {
  /** A contact with checkboxes that do, by their name, their label or the org, and some that do not. */
  const contact: ObjectDescribeResult = {
    ...CONTACT,
    fields: [
      field('Id', 'id', { createable: false, updateable: false }),
      field('LastName', 'string'),
      field('Disability__c', 'boolean', { nillable: false, label: 'Declared disability' }),
      field('Flag_3__c', 'boolean', { nillable: false, label: 'Union membership' }),
      field('RQTH__c', 'boolean', { nillable: false }),
      // An opt-out, whatever it is of and whoever says it personal: unticked,
      // it says the person agreed to be reached.
      field('HasOptedOutOfEmail', 'boolean', { nillable: false, label: 'Email Opt Out' }),
      field('DoNotCall', 'boolean', { nillable: false, label: 'Do Not Call' }),
      field('Religion_Opt_Out__c', 'boolean', { nillable: false }),
      field('Opt_Out_Of_Ethnicity_Survey__c', 'boolean', { nillable: false }),
      field('Flag_4__c', 'boolean', { nillable: false, label: 'Nationality survey opt-out' }),
      field('Flag_5__c', 'boolean', { nillable: false, label: 'Consentement au partage' }),
      // A check made, an account's follow-up: none says who someone is.
      field('Email_Verified__c', 'boolean', { nillable: false, label: 'Email Verified' }),
      field('Passport_Verified__c', 'boolean', { nillable: false, label: 'Passport Verified' }),
      field('Health_Check_Done__c', 'boolean', { nillable: false, label: 'Health Check Done' }),
      field('Address_Confirmed__c', 'boolean', { nillable: false, label: 'Address Confirmed' }),
      field('Active__c', 'boolean', { nillable: false, label: 'Active' }),
      // A formula: no insert sets it.
      field('Has_Disability__c', 'boolean', { createable: false, updateable: false }),
    ],
  };
  const describes = new Map([['Contact', contact]]);
  /**
   * RQTH, the French recognition of a disabled worker, which only the org's
   * admin tells, and two opt-outs and a consent the admin put in the GDPR as well.
   */
  const classified = new Map([
    [
      'Contact',
      {
        fields: new Map(
          (
            [
              ['RQTH__c', 'PHI'],
              ['HasOptedOutOfEmail', 'PII'],
              ['DoNotCall', 'PII'],
              ['Flag_5__c', 'PII'],
            ] as const
          ).map(([name, classification]) => [
            name.toLowerCase(),
            { name, classification: { complianceGroups: ['GDPR'], classification } },
          ]),
        ),
      },
    ],
  ]);
  const PERSONAL = ['Disability__c', 'Flag_3__c', 'RQTH__c'];
  /** The opt-outs the org's classification or the detector says personal, in the describe's order. */
  const OPT_OUTS = [
    'HasOptedOutOfEmail',
    'DoNotCall',
    'Religion_Opt_Out__c',
    'Opt_Out_Of_Ethnicity_Survey__c',
    'Flag_4__c',
    'Flag_5__c',
  ];
  const optOuts = OPT_OUTS.map((fieldApiName) => ({
    objectApiName: 'Contact',
    fieldApiName,
    optOut: true,
  }));

  it('unticks them in a run that anonymizes everything, and leaves an opt-out and a check made', () => {
    const detected = detectPersonalFields(new PIIDetector(), describes, classified, true);
    const engine = new ComplianceEngine();
    const rules = engine.generateRules(engine.buildProfile('every_personal_field', detected));
    const ticked = Object.fromEntries(
      contact.fields.filter((f) => f.type === 'boolean').map((f) => [f.name, true]),
    );
    const records: Record<string, unknown>[] = [{ Id: '003xx000001', ...ticked }];

    new SmartAnonymizer(undefined, 'everything-salt').anonymize(records, rules, 'Contact');

    expect(
      rules.filter((r) => r.fieldType === 'boolean').map((r) => [r.fieldApiName, r.method]),
    ).toEqual(PERSONAL.map((name) => [name, 'nullify']));
    expect(records[0]).toEqual({
      Id: '003xx000001',
      ...ticked,
      Disability__c: false,
      Flag_3__c: false,
      RQTH__c: false,
    });
  });

  it('copies them under another framework, which names them in its plan', () => {
    for (const read of [undefined, classified]) {
      const detected = detectPersonalFields(new PIIDetector(), describes, read);
      expect(detected.map((d) => d.fieldApiName)).toEqual(['LastName']);
    }

    const checkboxes = copiedCheckboxesOf(new PIIDetector(), describes, classified, false);
    const engine = new ComplianceEngine();
    const plan = { anonymizationSummary: engine.buildSummary([]) };

    const said = withCopiedCheckboxes(plan, checkboxes).anonymizationSummary.copiedCheckboxes;
    expect(said?.filter((c) => c.optOut !== true)).toEqual(
      PERSONAL.map((fieldApiName) => ({ objectApiName: 'Contact', fieldApiName })),
    );
    expect(said?.filter((c) => c.optOut === true)).toEqual(optOuts);
    // A plan with none says nothing of them.
    expect(withCopiedCheckboxes(plan, [])).toBe(plan);
  });

  it('names the opt-outs a run that anonymizes everything copies all the same', () => {
    expect(copiedCheckboxesOf(new PIIDetector(), describes, classified, true)).toEqual(optOuts);
  });

  it('unticks a check made of what someone is, which says it too, and one the org classifies', () => {
    const checks: ObjectDescribeResult = {
      ...CONTACT,
      fields: ['Disability_Verified__c', 'Passport_Verified__c', 'Email_Verified__c'].map((name) =>
        field(name, 'boolean', { nillable: false }),
      ),
    };
    const passport = {
      name: 'Passport_Verified__c',
      classification: { complianceGroups: ['GDPR'], classification: 'PII' as const },
    };

    expect(
      detectPersonalFields(
        new PIIDetector(),
        new Map([['Contact', checks]]),
        new Map([['Contact', { fields: new Map([['passport_verified__c', passport]]) }]]),
        true,
      ).map((d) => d.fieldApiName),
    ).toEqual(['Disability_Verified__c', 'Passport_Verified__c']);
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
      '  classification not read for Lead (INSUFFICIENT_ACCESS): a field the source org alone ' +
        'classifies as personal in Setup is written as the source holds it. Give the user the ' +
        'source is read as the permission View Setup and Configuration to have it anonymized',
    ]);
  });
});

describe('classificationNotReadOf', () => {
  const plan = {
    anonymizationSummary: {
      orgClassification: {
        fields: 0,
        refused: [
          { objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' },
          { objectApiName: 'Case', message: 'INSUFFICIENT_ACCESS' },
          { objectApiName: 'Asset', message: 'INSUFFICIENT_ACCESS' },
        ],
      },
    },
  };

  it('is of the objects the plan writes records of', () => {
    const writes = {
      objects: [
        { objectApiName: 'Lead', rows: 3 },
        { objectApiName: 'Case', rows: 0 },
      ],
    };

    expect(classificationNotReadOf(plan, writes)).toEqual([
      { objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' },
    ]);
  });

  it('is empty of a plan that anonymizes nothing, which asks the org nothing', () => {
    expect(
      classificationNotReadOf(
        { anonymizationSummary: {} },
        { objects: [{ objectApiName: 'Lead', rows: 3 }] },
      ),
    ).toEqual([]);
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
      field('Guardian_Name__c', 'string'),
      field('Product_Name__c', 'string'),
      field('Website', 'url'),
      field('TickerSymbol', 'string'),
      field('Contract_Url__c', 'url'),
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
    for (const added of ['Name', 'BillingCity', 'Description', 'Guardian_Name__c']) {
      expect(standard.map((d) => d.fieldApiName)).not.toContain(added);
    }
    expect(methods).toMatchObject({
      Name: 'fake',
      BillingCity: 'fake',
      Description: 'redact',
      Guardian_Name__c: 'fake',
      Website: 'nullify',
      TickerSymbol: 'nullify',
    });
    expect(methods).not.toHaveProperty('Contract_Url__c');
    expect(methods).not.toHaveProperty('Product_Name__c');
    // The anonymizer keeps no prefix of a value: a postal code is emptied.
    expect(methods.BillingPostalCode).toBe('nullify');
    expect(methods).not.toHaveProperty('AnnualRevenue');
    expect(methods).not.toHaveProperty('ParentId');
  });

  it('names the same sender the same on each of their emails, under every_personal_field alone', () => {
    const EMAIL_MESSAGE: ObjectDescribeResult = {
      ...ACCOUNT,
      name: 'EmailMessage',
      fields: [
        field('Id', 'id', { createable: false, updateable: false }),
        field('FromName', 'string'),
        field('FromAddress', 'email'),
      ],
    };
    const detected = detectPersonalFields(
      new PIIDetector(),
      new Map([['EmailMessage', EMAIL_MESSAGE]]),
      undefined,
      true,
    );
    const engine = new ComplianceEngine();
    const rulesOf = (framework: 'every_personal_field' | 'gdpr') =>
      engine.generateRules(engine.buildProfile(framework, detected));
    const records = ['zoe.bell@mail.example', 'ZOE.BELL@mail.example', 'zoe@other.example'].map(
      (FromAddress, n): Record<string, unknown> => ({
        Id: `02s00000000000${n}AAA`,
        FromName: 'Zoe Bell',
        FromAddress,
      }),
    );
    new SmartAnonymizer(undefined, 'k').anonymize(
      records,
      rulesOf('every_personal_field'),
      'EmailMessage',
    );

    const [first, again, another] = records.map((record) => String(record.FromName));
    expect(first).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    expect(again).toBe(first);
    expect(another).not.toBe(first);
    expect(rulesOf('gdpr').filter((rule) => rule.nameOfAddress !== undefined)).toEqual([]);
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

describe('a person’s name in a field of the org’s own', () => {
  it('takes a made-up name under a framework, or a token where the org holds the field unique', () => {
    const describes = new Map<string, ObjectDescribeResult>([
      [
        'Contact',
        {
          ...CONTACT,
          fields: [
            field('Id', 'id', { createable: false, updateable: false }),
            field('MiddleName', 'string'),
            field('Prenom__c', 'string'),
            field('Nom_de_famille__c', 'string', { unique: true }),
          ],
        },
      ],
    ]);
    const engine = new ComplianceEngine();
    const rules = engine.generateRules(
      engine.buildProfile('gdpr', detectPersonalFields(new PIIDetector(), describes)),
    );
    const [row] = new SmartAnonymizer(undefined, 'name-salt').anonymize(
      [
        {
          Id: '003xx000001',
          MiddleName: 'Odile',
          Prenom__c: 'Jeanne',
          Nom_de_famille__c: 'Martin',
        },
      ],
      rules,
      'Contact',
    );

    expect(row).toMatchObject({
      MiddleName: expect.stringMatching(/^[A-Z][a-z]+$/),
      Prenom__c: expect.stringMatching(/^[A-Z][a-z]+$/),
      Nom_de_famille__c: expect.stringMatching(/^fake_[0-9a-f]{8}$/),
    });
    expect(row).not.toMatchObject({ MiddleName: 'Odile' });
    expect(row).not.toMatchObject({ Prenom__c: 'Jeanne' });
  });
});

describe('a personal field the org requires', () => {
  const REQUIRED = { nillable: false };
  const CONTACT_THERE: ObjectDescribeResult = {
    ...CONTACT,
    fields: [
      field('Id', 'id', { createable: false, updateable: false }),
      field('Geburtsdatum__c', 'date', REQUIRED),
      field('Site__Latitude__s', 'double', REQUIRED),
      field('Company_Website__c', 'url', REQUIRED),
      field('Home__CountryCode__s', 'picklist', REQUIRED),
      field('Date_Naissance__c', 'date'),
    ],
  };

  it('takes a made-up value where the mode everything would empty it, and the plan says so', () => {
    const detected = detectPersonalFields(
      new PIIDetector(),
      new Map([['Contact', CONTACT_THERE]]),
      undefined,
      true,
    );
    const engine = new ComplianceEngine();
    const rules = engine.generateRules(engine.buildProfile('every_personal_field', detected));
    const [row] = new SmartAnonymizer(undefined, 'required-salt').anonymize(
      [
        {
          Id: '003xx000001',
          Geburtsdatum__c: '1984-02-09',
          Site__Latitude__s: 48.8,
          Company_Website__c: 'https://a.example',
          Home__CountryCode__s: 'FR',
          Date_Naissance__c: '1984-02-09',
        },
      ],
      rules,
      'Contact',
    );

    // Emptied, the target refuses the whole record (REQUIRED_FIELD_MISSING).
    expect(row).toMatchObject({
      Geburtsdatum__c: '1970-01-01',
      Site__Latitude__s: 0,
      Company_Website__c: expect.stringMatching(/^fake_[0-9a-f]{8}$/),
      // The org's list is not known here: emptied, and the org names it.
      Home__CountryCode__s: null,
      Date_Naissance__c: null,
    });
    expect(Object.fromEntries(rules.map((r) => [r.fieldApiName, r.method]))).toEqual({
      Geburtsdatum__c: 'fake',
      Site__Latitude__s: 'fake',
      Company_Website__c: 'fake',
      Home__CountryCode__s: 'nullify',
      Date_Naissance__c: 'nullify',
    });
  });

  it('is not emptied by a choice of the review either', () => {
    const detected = detectPersonalFields(
      new PIIDetector(),
      new Map([['Contact', CONTACT_THERE]]),
      undefined,
      true,
    );
    const engine = new ComplianceEngine();
    const rules = engine.generateRules(
      engine.buildProfile('every_personal_field', detected, [
        { objectApiName: 'Contact', fieldApiName: 'Geburtsdatum__c', method: 'nullify' },
      ]),
    );
    const [row] = new SmartAnonymizer(undefined, 'required-salt').anonymize(
      [{ Id: '003xx000001', Geburtsdatum__c: '1984-02-09' }],
      rules,
      'Contact',
    );
    expect(row.Geburtsdatum__c).toBe('1970-01-01');
  });
});

describe('the graph of a plan', () => {
  const GRAPH = {
    nodes: ['Contact', 'Product2'].map((objectApiName) => ({
      objectApiName,
      piiFields: [],
      anonymizationRules: [],
    })),
  } as unknown as AutopilotGraph;

  it('holds on each object its personal fields and the rules of the run, and leaves the one it is given', () => {
    const engine = new ComplianceEngine();
    const profile = engine.buildProfile(
      'gdpr',
      detectPersonalFields(new PIIDetector(), new Map([['Contact', CONTACT]])),
    );
    const rules = engine.generateRules(profile);
    const [contact, product] = withPersonalFields(GRAPH, profile.autoDetectedPII, rules).nodes;

    expect(contact.piiFields.map((f) => f.fieldApiName)).toContain('Email');
    expect(contact.anonymizationRules).toEqual(rules);
    expect([product.piiFields, product.anonymizationRules]).toEqual([[], []]);
    expect(GRAPH.nodes[0].anonymizationRules).toEqual([]);
  });

  it('stays the one it is given where nothing is anonymized', () => {
    expect(withPersonalFields(GRAPH, [], [])).toBe(GRAPH);
  });
});

describe('what a run writes over the values it anonymizes', () => {
  /** Every framework that anonymizes. */
  const FRAMEWORKS: ComplianceFrameworkType[] = [
    'gdpr',
    'ccpa',
    'hipaa',
    'pci_dss',
    'custom',
    'every_personal_field',
  ];

  /** The plan and the row a run writes of a contact holding `values` in `fields`. */
  function written(
    framework: ComplianceFrameworkType,
    fields: FieldDescribeResult[],
    values: Record<string, unknown>,
  ) {
    const engine = new ComplianceEngine();
    const describes = new Map([['Contact', { ...CONTACT, fields }]]);
    const everything = framework === 'every_personal_field';
    const profile = engine.buildProfile(
      framework,
      detectPersonalFields(new PIIDetector(), describes, undefined, everything),
    );
    const rules = engine.generateRules(profile);
    const [row] = new SmartAnonymizer(undefined, 'fit-salt').anonymize(
      [{ Id: '003xx000001', ...values }],
      rules,
      'Contact',
    );
    return {
      row,
      planned: Object.fromEntries(rules.map((r) => [r.fieldApiName, r.method])),
      report: engine.generateReport(profile, rules, new Map(), 'src', 'tgt', fields.length),
    };
  }

  /** A field labelled as Setup labels a new one: its name, its underscores spaces. */
  const custom = (name: string, type: string, length?: number) =>
    field(name, type, {
      label: name.replace(/__c$/, '').replace(/_/g, ' '),
      ...(length !== undefined ? { length } : {}),
    });

  it('empties a number named like personal data and plans it emptied, where a made-up text cost the whole call', () => {
    const fields = [
      custom('Email_Open_Count__c', 'double'),
      custom('SSN_Last_4__c', 'int'),
      custom('Health_Score__c', 'percent'),
      custom('Patient_Balance__c', 'currency'),
    ];
    for (const framework of FRAMEWORKS) {
      const { row, planned } = written(framework, fields, {
        Email_Open_Count__c: 12,
        SSN_Last_4__c: 6789,
        Health_Score__c: 80,
        Patient_Balance__c: 52000,
      });
      for (const { name } of fields) {
        // Four digits of a social security number are a person's: made up in
        // the mode that anonymizes everything, and planned so.
        if (framework === 'every_personal_field' && name === 'SSN_Last_4__c') {
          expect(String(row[name])).toMatch(/^[1-9]\d{3}$/);
          expect(row[name]).not.toBe(6789);
          expect(planned[name]).toBe('fake');
          continue;
        }
        expect(row[name], `${framework} ${name}`).toBeNull();
        expect(planned[name], `${framework} ${name}`).toBe('nullify');
      }
    }
  });

  describe('a person’s number held as a number', () => {
    /** The fields of the fixture, as a describe gives them. */
    const described = (fields: readonly NumberField[]) =>
      fields.map(({ name, type, value: _value, ...held }) => ({ ...custom(name, type), ...held }));
    const FIELDS = [...PERSONAL_NUMBERS, ...LOOK_ALIKES, ...COMPUTED_NUMBERS];
    const HELD = rowOf(FIELDS);

    it('takes a made-up one where the run anonymizes everything, and what looks like it stays as read', () => {
      const { row, planned, report } = written('every_personal_field', described(FIELDS), HELD);

      for (const { name, value } of PERSONAL_NUMBERS) {
        expect(typeof row[name], name).toBe('number');
        expect(row[name], name).not.toBe(value);
        expect(planned[name], name).toBe('fake');
      }
      for (const { name } of PHONE_NUMBERS) expect(isFictional(row[name]), name).toBe(true);
      for (const { name, value } of IDENTITY_NUMBERS) {
        expect(String(row[name]), name).toHaveLength(String(value).length);
      }
      expect(row).toMatchObject(rowOf([...LOOK_ALIKES, ...COMPUTED_NUMBERS]));
      expect(Object.keys(planned).sort()).toEqual(PERSONAL_NUMBERS.map((f) => f.name).sort());
      // The report names the fields it anonymized, and nothing they held.
      expect(report.entries.map((e) => e.fieldApiName).sort()).toEqual(Object.keys(planned).sort());

      // The same number, the same one made up, in another run of the plan too.
      const again = written('every_personal_field', described(FIELDS), HELD).row;
      expect(again).toEqual(row);
    });

    it('is given to no two records where the org holds the field unique, and never empty where it is required', () => {
      const fields = described([
        numberField('Mobile__c', 0, { unique: true, nillable: false }),
        numberField('NIR__c', 0, { precision: 8, unique: true }),
      ]);
      const engine = new ComplianceEngine();
      const rules = engine.generateRules(
        engine.buildProfile(
          'every_personal_field',
          detectPersonalFields(
            new PIIDetector(),
            new Map([['Contact', { ...CONTACT, fields }]]),
            undefined,
            true,
          ),
        ),
      );
      const rows = Array.from({ length: 12_000 }, (_, i) => ({
        Id: `003xx${i}`,
        Mobile__c: 33_612_000_000 + i,
        NIR__c: 10_000_000 + i,
      }));
      const written = new SmartAnonymizer(undefined, 'fit-salt').anonymize(rows, rules, 'Contact');

      for (const name of ['Mobile__c', 'NIR__c'] as const) {
        const values = written.map((row) => row[name]);
        expect(values.every((value) => typeof value === 'number')).toBe(true);
        expect(new Set(values).size, name).toBe(rows.length);
      }
    });

    it('is emptied by the frameworks that name it, and by a rule that says to', () => {
      const fields = described([
        numberField('SSN__c', 185_077_512_345_678),
        numberField('Mobile__c', 33_612_345_678),
      ]);
      const held = { SSN__c: 185_077_512_345_678, Mobile__c: 33_612_345_678 };
      expect(written('gdpr', fields, held).row.SSN__c).toBeNull();

      const engine = new ComplianceEngine();
      const detected = detectPersonalFields(
        new PIIDetector(),
        new Map([['Contact', { ...CONTACT, fields }]]),
        undefined,
        true,
      );
      const rules = engine
        .generateRules(engine.buildProfile('every_personal_field', detected))
        .map((rule) => ({ ...rule, method: 'nullify' as const }));
      const [row] = new SmartAnonymizer(undefined, 'fit-salt').anonymize(
        [{ Id: '003xx000001', ...held }],
        rules,
        'Contact',
      );
      expect(row).toEqual({ Id: '003xx000001', SSN__c: null, Mobile__c: null });
    });
  });

  it('writes no value longer than its field, and still a different one per record', () => {
    const fields = [
      custom('SSN__c', 'string', 11),
      custom('Passport__c', 'string', 9),
      custom('Religion__c', 'string', 20),
    ];
    for (const framework of FRAMEWORKS) {
      const { row } = written(framework, fields, {
        SSN__c: '123-45-6789',
        Passport__c: '12AB34567',
        Religion__c: 'Quaker',
      });
      for (const { name, length } of fields) {
        const value = String(row[name] ?? '');
        expect(value.length, `${framework} ${name}=${value}`).toBeLessThanOrEqual(length ?? 0);
      }
    }
    const [a, b] = ['003xx000001', '003xx000002'].map(
      (Id) => written('gdpr', fields, { Id, SSN__c: '123-45-6789' }).row.SSN__c,
    );
    expect(a).not.toBe(b);
  });

  it('leaves no letter of a religion, an origin or an opinion to read under CCPA', () => {
    const fields = [
      custom('Religion__c', 'string', 40),
      custom('Ethnicity__c', 'string', 40),
      custom('Political_Opinion__c', 'string', 40),
    ];
    const { row, planned } = written('ccpa', fields, {
      Religion__c: 'Quaker',
      Ethnicity__c: 'Basque',
      Political_Opinion__c: 'Liberal',
    });
    expect(planned).toEqual({
      Religion__c: 'hash',
      Ethnicity__c: 'hash',
      Political_Opinion__c: 'hash',
    });
    expect(JSON.stringify(row)).not.toMatch(/aker|sque|eral/);
  });

  it('masks a card number and empties what authenticates the card under PCI-DSS, which copied them all as the source held them', () => {
    const fields = [
      custom('Card_Number__c', 'string', 20),
      custom('CVV__c', 'string', 4),
      custom('Card_Pin__c', 'string', 8),
      custom('Card_Expiration_Date__c', 'string', 10),
      custom('Credit_Card_Expiry__c', 'string', 10),
      custom('Card_Expiry_Month__c', 'picklist'),
      custom('Magnetic_Stripe_Data__c', 'string', 80),
    ];
    const values = {
      Card_Number__c: '4111 1111 1111 1111',
      CVV__c: '123',
      Card_Pin__c: '123456',
      Card_Expiration_Date__c: '12/2027',
      Credit_Card_Expiry__c: '12/2027',
      Card_Expiry_Month__c: '12',
      Magnetic_Stripe_Data__c: '%B4111111111111111^DOE/J^2712',
    };
    const { row, report } = written('pci_dss', fields, values);

    expect(row).toEqual({
      Id: '003xx000001',
      Card_Number__c: '***************1111',
      CVV__c: null,
      Card_Pin__c: null,
      Card_Expiration_Date__c: null,
      Credit_Card_Expiry__c: null,
      Card_Expiry_Month__c: null,
      Magnetic_Stripe_Data__c: null,
    });
    // The report names the rule each field was written by.
    expect(
      Object.fromEntries(report.entries.map((e) => [e.fieldApiName, e.ruleApplied])),
    ).toMatchObject({ Card_Number__c: 'pci-01', CVV__c: 'pci-02', Card_Expiry_Month__c: 'pci-02' });

    // No framework that anonymizes leaves one as it was read.
    for (const framework of FRAMEWORKS) {
      const other = written(framework, fields, values).row;
      for (const [name, held] of Object.entries(values)) {
        expect(other[name], `${framework} ${name}`).not.toBe(held);
      }
    }
  });
});
