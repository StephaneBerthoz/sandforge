import { describe, expect, it, vi } from 'vitest';
import { AUTO_PERSONAL_TEMPLATE_ID } from '@sandforge/shared';

import { describesNoField } from '../../core/metadata/describesNoField.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { NO_FIELD_FOUND, type ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import { noFieldClassified } from '../../test/noFieldClassified.js';
import { ANONYMIZATION_TEMPLATES } from '../../bridge/templates/anonymizationTemplates.js';
import {
  AUTO_PERSONAL_TEMPLATE,
  defaultAutomaticObjects,
  frozenAutomaticTemplate,
  isAutomaticTemplate,
  planAutomaticTemplate,
} from './automaticTemplate.js';

/** A field people write. */
function field(name: string, type: string, extra: Record<string, unknown> = {}) {
  return { name, label: name, type, createable: true, updateable: true, nillable: true, ...extra };
}

/** An object as the org describes it, its Id beside the fields given. */
function described(name: string, fields: unknown[]) {
  const id = field('Id', 'id', { createable: false, updateable: false });
  return { name, label: name, queryable: true, fields: [id, ...fields] };
}

/** A rule of a template on one field. */
function rule(fieldPattern: string) {
  return { fieldPattern, ruleType: 'redact' as const, description: '' };
}

/** What an activity holds: its subject, typed over a list, its text, and what it is picked from. */
const ACTIVITY = [
  field('Subject', 'combobox', { length: 255 }),
  field('Description', 'textarea'),
  field('Status', 'picklist'),
  field('WhoId', 'reference'),
];

const DESCRIBES: Record<string, unknown> = {
  Task: described('Task', ACTIVITY),
  Event: described('Event', ACTIVITY),
  Case: described('Case', [
    field('Subject', 'string'),
    field('Description', 'textarea'),
    field('SuppliedName', 'string'),
    field('SuppliedEmail', 'email'),
    field('Reason', 'picklist'),
  ]),
  Course__c: described('Course__c', [field('Subject__c', 'string'), field('Subject', 'string')]),
  Contact: {
    name: 'Contact',
    label: 'Contact',
    queryable: true,
    fields: [
      field('Id', 'id', { createable: false, updateable: false }),
      field('AccountId', 'reference'),
      field('FirstName', 'string'),
      field('LastName', 'string', { nillable: false }),
      field('Email', 'email'),
      field('Phone', 'phone'),
      field('MailingStreet', 'textarea', { compoundFieldName: 'MailingAddress' }),
      field('MailingCity', 'string', { compoundFieldName: 'MailingAddress' }),
      field('MailingPostalCode', 'string', { compoundFieldName: 'MailingAddress' }),
      field('Birthdate', 'date'),
      field('Description', 'textarea'),
      field('Reference__c', 'string'),
      field('Full_Name__c', 'string', { calculated: true, createable: false, updateable: false }),
      field('Do_Not_Call__c', 'boolean'),
    ],
  },
  Account: {
    name: 'Account',
    label: 'Account',
    queryable: true,
    fields: [
      field('Id', 'id', { createable: false, updateable: false }),
      field('Name', 'string', { nillable: false }),
      field('BillingCity', 'string', { compoundFieldName: 'BillingAddress' }),
      field('AnnualRevenue', 'currency'),
    ],
  },
};

/** An org with a contact and an account describe, and no record. */
function org(refused: readonly string[] = []) {
  return {
    describe: vi.fn(async (name: string) => {
      if (refused.includes(name)) throw new Error(`sObject type '${name}' is not supported.`);
      const described = DESCRIBES[name];
      if (!described) throw new Error(`sObject type '${name}' is not supported.`);
      return described;
    }),
    query: vi.fn(async () => ({ totalSize: 0, records: [] })),
  };
}

/** The org's FieldDefinition answer: `Reference__c` in GDPR, a hidden custom field in PII. */
function tooling(): ToolingRead {
  return {
    query: vi.fn(async (soql: string) => ({
      done: true,
      totalSize: 2,
      records: soql.includes("'Contact'")
        ? [
            {
              QualifiedApiName: 'Reference__c',
              DataType: 'Text(40)',
              ComplianceGroup: 'GDPR',
              SecurityClassification: null,
              BusinessStatus: null,
              IsFieldHistoryTracked: false,
            },
            {
              QualifiedApiName: 'Secret__c',
              DataType: 'Text(40)',
              ComplianceGroup: 'PII',
              SecurityClassification: null,
              BusinessStatus: null,
              IsFieldHistoryTracked: false,
            },
          ]
        : [],
    })),
    more: vi.fn(),
  } as unknown as ToolingRead;
}

describe('the automatic template', () => {
  it('is listed with no rule, and known by its id', () => {
    expect(AUTO_PERSONAL_TEMPLATE).toMatchObject({
      id: AUTO_PERSONAL_TEMPLATE_ID,
      automatic: true,
      rules: [],
    });
    expect(isAutomaticTemplate({ id: 'tpl-auto-personal' })).toBe(true);
    expect(isAutomaticTemplate({ id: 'tpl-gdpr-standard' })).toBe(false);
  });

  it('masks, with no object named, the objects of the templates that ship, and the tasks and events of these people', () => {
    expect(defaultAutomaticObjects(ANONYMIZATION_TEMPLATES)).toEqual([
      'Contact',
      'Lead',
      'Account',
      'Opportunity',
      'Case',
      'Task',
      'Event',
    ]);
    // Each once, were a template to name one of them.
    expect(defaultAutomaticObjects([{ rules: [rule('task.Description')] }])).toEqual([
      'task',
      'Event',
    ]);
  });

  it('redacts the subject and the text of a task, of an event, of a case and of an email, and leaves the lists beside them', async () => {
    const conn = org();
    const read = conn.describe.getMockImplementation()!;
    conn.describe.mockImplementation(async (name) =>
      name === 'EmailMessage'
        ? described(name, [
            field('Subject', 'string'),
            field('TextBody', 'textarea'),
            field('Status', 'picklist'),
          ])
        : read(name),
    );
    const { template, plan } = await planAutomaticTemplate(
      conn,
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Task', 'Event', 'Case', 'EmailMessage'] },
      [],
    );
    expect(template.rules.map((r) => [r.fieldPattern, r.ruleType])).toEqual([
      ['Task.Description', 'redact'],
      ['Task.Subject', 'redact'],
      ['Event.Description', 'redact'],
      ['Event.Subject', 'redact'],
      ['Case.Description', 'redact'],
      ['Case.Subject', 'redact'],
      ['Case.SuppliedEmail', 'fake'],
      ['Case.SuppliedName', 'fake'],
      ['EmailMessage.Subject', 'redact'],
      ['EmailMessage.TextBody', 'redact'],
    ]);
    expect(plan.unwritable).toEqual([]);
  });

  it('reads the other texts of one line of an object for what they may say of a person, and names those a write finds records by, which it leaves', async () => {
    const conn = org();
    conn.describe.mockResolvedValue(
      described('Course__c', [
        field('Name', 'string'),
        field('Subject', 'string'),
        field('Legacy_Key__c', 'string', { externalId: true }),
        field('Badge__c', 'string', { unique: true }),
        field('Level__c', 'picklist'),
        field('Code__c', 'string', { createable: false, updateable: false }),
      ]),
    );
    const { template, plan } = await planAutomaticTemplate(
      conn,
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Course__c'] },
      [],
    );
    expect(template.rules.map((r) => [r.fieldPattern, r.ruleType])).toEqual([
      ['Course__c.Name', 'redact'],
      ['Course__c.Subject', 'redact'],
    ]);
    expect(plan.keysLeft).toEqual([
      { objectApiName: 'Course__c', fieldApiName: 'Legacy_Key__c' },
      { objectApiName: 'Course__c', fieldApiName: 'Badge__c' },
    ]);
    // None is named where no text of one line is left so.
    const task = await planAutomaticTemplate(
      org(),
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Task'] },
      [],
    );
    expect(task.plan).not.toHaveProperty('keysLeft');
  });

  it('gives no rule to an object the user may not edit, and names its personal fields', async () => {
    const readOnly = org();
    const task = DESCRIBES['Task'] as object;
    readOnly.describe.mockImplementation(async (name: string) =>
      name === 'Task' ? { ...task, updateable: false } : (DESCRIBES[name] as object),
    );
    const { template, plan } = await planAutomaticTemplate(
      readOnly,
      new PIIDetector(),
      { orgId: 'org-1' },
      ['Account', 'Task'],
    );
    expect(template.rules.map((r) => r.fieldPattern)).toEqual([
      'Account.BillingCity',
      'Account.Name',
    ]);
    expect(plan.unwritable).toEqual([
      { objectApiName: 'Task', fieldApiName: 'Description' },
      { objectApiName: 'Task', fieldApiName: 'Subject' },
    ]);
  });

  describe('the other objects of the org', () => {
    /** An org with invoices, notes on its cases, a log of no one, emails and an empty object. */
    const HOLDS = {
      ...DESCRIBES,
      Invoice__c: described('Invoice__c', [field('Billed_To_Email__c', 'email')]),
      CaseComment: described('CaseComment', [field('CommentBody', 'textarea')]),
      EmailMessage: described('EmailMessage', [field('TextBody', 'textarea')]),
      Rate__c: described('Rate__c', [field('Value__c', 'double')]),
      Empty__c: described('Empty__c', [field('Notes__c', 'textarea')]),
      ApexClass: described('ApexClass', [field('Body', 'textarea')]),
    } as Record<string, unknown>;

    function orgOf(names: readonly string[]) {
      return {
        ...org(),
        describe: vi.fn(async (name: string) => HOLDS[name]),
        describeGlobal: vi.fn(async () => ({
          sobjects: names.map((name) => ({
            name,
            queryable: true,
            updateable: true,
            layoutable: !['CaseComment', 'ApexClass'].includes(name),
          })),
        })),
      };
    }

    const FIGURES = new Map([
      ['Contact', 40],
      ['CaseComment', 310],
      ['EmailMessage', 2140],
      ['Invoice__c', 1204],
      ['Rate__c', 9000],
      ['Empty__c', 0],
      ['ApexClass', 800],
    ]);

    it('are named with their records, the largest first, where they hold some and a personal field, and masked by none of its rules', async () => {
      const conn = orgOf([...FIGURES.keys()]);
      const figures = vi.fn(async () => FIGURES);
      const { template, plan } = await planAutomaticTemplate(
        conn,
        new PIIDetector(),
        { orgId: 'org-1' },
        ['Contact'],
        undefined,
        { figures },
      );
      expect(plan.otherObjects).toEqual([
        { objectApiName: 'EmailMessage', records: 2140, neverChanged: true },
        { objectApiName: 'Invoice__c', records: 1204 },
        { objectApiName: 'CaseComment', records: 310 },
      ]);
      expect(plan.otherObjectsNotRead).toBeUndefined();
      expect(plan.objects).toEqual(['Contact']);
      expect(new Set(template.rules.map((r) => r.fieldPattern.split('.')[0]))).toEqual(
        new Set(['Contact']),
      );
      // Every count in one request, and no describe of an object that holds nothing.
      expect(figures).toHaveBeenCalledTimes(1);
      expect(conn.describeGlobal).toHaveBeenCalledTimes(1);
      expect(conn.describe.mock.calls.flat()).not.toContain('Empty__c');
      expect(conn.describe.mock.calls.flat()).not.toContain('ApexClass');
    });

    it('are not looked for by a run that names its objects', async () => {
      const figures = vi.fn(async () => FIGURES);
      const { plan } = await planAutomaticTemplate(
        orgOf([...FIGURES.keys()]),
        new PIIDetector(),
        { orgId: 'org-1', objects: ['Contact'] },
        ['Contact'],
        undefined,
        { figures },
      );
      expect(figures).not.toHaveBeenCalled();
      expect(plan).not.toHaveProperty('otherObjects');
    });

    it('are said not looked for, and why', async () => {
      const { plan } = await planAutomaticTemplate(
        orgOf([...FIGURES.keys()]),
        new PIIDetector(),
        { orgId: 'org-1' },
        ['Contact'],
        undefined,
        { unread: 'MAX_REQUESTS' },
      );
      expect(plan.otherObjectsUnread).toBe('MAX_REQUESTS');
      expect(plan).not.toHaveProperty('otherObjects');
    });
  });

  it('plans a rule for every personal field of a contact: names, contact points, address, birthdate, the classified field and the long text', async () => {
    const { template, plan } = await planAutomaticTemplate(
      org(),
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Contact'] },
      ['Contact'],
      tooling(),
    );

    const rules = Object.fromEntries(template.rules.map((r) => [r.fieldPattern, r.ruleType]));
    expect(rules).toEqual({
      'Contact.Birthdate': 'nullify',
      'Contact.Description': 'redact',
      'Contact.Email': 'fake',
      'Contact.FirstName': 'fake',
      'Contact.LastName': 'fake',
      'Contact.MailingCity': 'fake',
      'Contact.MailingPostalCode': 'truncate',
      'Contact.MailingStreet': 'fake',
      'Contact.Phone': 'fake',
      'Contact.Reference__c': 'fake',
    });
    expect(template).toMatchObject({ id: AUTO_PERSONAL_TEMPLATE_ID, automatic: true });
    // No Id, lookup, checkbox or formula; the formula a person's name is read
    // from is named, as no run may write it.
    expect(plan.unwritable).toEqual([]);
    expect(plan).toMatchObject({
      objects: ['Contact'],
      defaultObjects: false,
      hidden: [{ objectApiName: 'Contact', fieldApiName: 'Secret__c' }],
      toolingRequests: 1,
    });
    expect(plan.rules).toHaveLength(10);
  });

  it('names the first or the last name hidden from the user, which no rule masks', async () => {
    const seen = org();
    const described = DESCRIBES['Contact'] as { fields: Array<{ name: string }> };
    seen.describe.mockResolvedValue({
      ...described,
      fields: described.fields.filter(({ name }) => name !== 'FirstName'),
    });
    const planOf = async (from: ReturnType<typeof org>) =>
      planAutomaticTemplate(
        from,
        new PIIDetector(),
        { orgId: 'org-1', objects: ['Contact'] },
        ['Contact'],
        tooling(),
      );

    const { template, plan } = await planOf(seen);
    expect(plan.hiddenNames).toEqual([{ objectApiName: 'Contact', fieldApiName: 'FirstName' }]);
    expect(template.rules.map((rule) => rule.fieldPattern)).not.toContain('Contact.FirstName');
    // The org classifies neither: they are said apart.
    expect(plan.hidden).toEqual([{ objectApiName: 'Contact', fieldApiName: 'Secret__c' }]);
    expect((await planOf(org())).plan.hiddenNames).toBeUndefined();
  });

  it('names the checkboxes that say what a person chose, which it leaves while it unticks the others', async () => {
    const boxed = org();
    const described = DESCRIBES['Contact'] as { fields: unknown[] };
    boxed.describe.mockResolvedValue({
      ...described,
      fields: [
        ...described.fields,
        field('Has_Disability__c', 'boolean'),
        field('Religion_Opt_Out__c', 'boolean'),
      ],
    });
    const { template, plan } = await planAutomaticTemplate(
      boxed,
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Contact'] },
      ['Contact'],
    );

    expect(plan.optOuts).toEqual([
      { objectApiName: 'Contact', fieldApiName: 'Religion_Opt_Out__c' },
    ]);
    const masked = template.rules.map((rule) => rule.fieldPattern);
    expect(masked).toContain('Contact.Has_Disability__c');
    expect(masked).not.toContain('Contact.Religion_Opt_Out__c');
  });

  it('names the objects whose Name it replaces as a person’s, by their own fields, and no other', async () => {
    const people = org();
    people.describe.mockImplementation((object: string) =>
      Promise.resolve(
        described(object, [
          field('Name', 'string', { nameField: true, length: 80 }),
          field('First_Name__c', 'string'),
          field('DOB__c', 'date'),
        ]),
      ),
    );
    const { template, plan } = await planAutomaticTemplate(
      people,
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Patient__c', 'Invoice__c'] },
      ['Contact'],
    );

    expect(plan.personObjects).toEqual(['Patient__c']);
    expect(template.rules).toContainEqual(
      expect.objectContaining({ fieldPattern: 'Patient__c.Name', ruleType: 'fake' }),
    );
  });

  it('masks a business account name and leaves its revenue', async () => {
    const { template } = await planAutomaticTemplate(
      org(),
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Account'] },
      [],
    );
    expect(template.rules.map((r) => r.fieldPattern)).toEqual([
      'Account.BillingCity',
      'Account.Name',
    ]);
  });

  it('takes the objects of the templates that ship when the run names none, and names those the org would not read', async () => {
    const { plan } = await planAutomaticTemplate(org(), new PIIDetector(), { orgId: 'org-1' }, [
      'Contact',
      'Lead',
    ]);
    expect(plan.defaultObjects).toBe(true);
    expect(plan.objects).toEqual(['Contact']);
    expect(plan.unread).toEqual([
      { objectApiName: 'Lead', message: "sObject type 'Lead' is not supported." },
    ]);
  });

  it('masks nothing of an object the org describes without a field, and names it unread', async () => {
    const conn = org();
    const { plan, template } = await planAutomaticTemplate(
      {
        ...conn,
        describe: async (name: string) => ({ ...described(name, []), fields: [] }),
      },
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Contact'] },
      [],
    );

    expect(plan).toMatchObject({
      objects: [],
      unread: [{ objectApiName: 'Contact', message: describesNoField('Contact') }],
    });
    expect(template.rules).toEqual([]);
  });

  it('adds to the shipped objects those of the org where it classifies a field, and says where each comes from', async () => {
    const patient = {
      name: 'Patient__c',
      label: 'Patient',
      queryable: true,
      fields: [
        field('Id', 'id', { createable: false, updateable: false }),
        field('Code__c', 'string'),
      ],
    };
    const conn = {
      ...org(),
      describe: vi.fn(async (name: string) => (name === 'Patient__c' ? patient : DESCRIBES[name])),
      describeGlobal: vi.fn(async () => ({
        sobjects: [
          { name: 'Contact', queryable: true, updateable: true, layoutable: true },
          { name: 'Patient__c', queryable: true, updateable: true, layoutable: true },
          { name: 'Invoice__c', queryable: true, updateable: true, layoutable: true },
          { name: 'ContactHistory', queryable: true, updateable: false, layoutable: false },
        ],
      })),
    };
    const asked: string[] = [];
    const read: ToolingRead = {
      query: async (soql: string) => {
        asked.push(soql);
        // The search: Patient__c holds a field in HIPAA, Contact one in GDPR.
        if (soql.endsWith('ComplianceGroup != null')) {
          return {
            done: true,
            records: [
              { EntityDefinition: { QualifiedApiName: 'Patient__c' }, ComplianceGroup: 'HIPAA' },
              { EntityDefinition: { QualifiedApiName: 'Contact' }, ComplianceGroup: 'GDPR' },
            ],
          };
        }
        if (soql.endsWith('!= null')) return { done: true, records: [] };
        return {
          done: true,
          records: soql.includes("'Patient__c'")
            ? [
                {
                  EntityDefinition: { QualifiedApiName: 'Patient__c' },
                  QualifiedApiName: 'Code__c',
                  ComplianceGroup: 'HIPAA',
                },
              ]
            : [],
        };
      },
    };

    const { plan, template } = await planAutomaticTemplate(
      conn,
      new PIIDetector(),
      { orgId: 'org-1' },
      ['Contact'],
      read,
    );

    expect(plan.objects).toEqual(['Contact', 'Patient__c']);
    expect(plan.classifiedObjects).toEqual(['Patient__c']);
    expect(plan.classifiedObjectsUnread).toBeUndefined();
    expect(template.rules.map((r) => r.fieldPattern)).toContain('Patient__c.Code__c');
    // The search's two statements, and the classification of the two objects in one.
    expect(plan.toolingRequests).toBe(3);
    expect(asked.filter((soql) => soql.includes('ContactHistory'))).toEqual([]);
  });

  it('takes neither the users nor what sets up the org, whose fields an admin classified', async () => {
    const conn = {
      ...org(),
      describeGlobal: vi.fn(async () => ({
        sobjects: ['Contact', 'User', 'Organization', 'Group'].map((name) => ({
          name,
          queryable: true,
          updateable: true,
          layoutable: true,
        })),
      })),
    };
    const asked: string[] = [];
    // Every object it is asked of holds a field classified as personal.
    const read: ToolingRead = {
      query: async (soql: string) => {
        asked.push(soql);
        return {
          done: true,
          records: ['User', 'Organization', 'Group']
            .filter((name) => soql.includes(`'${name}'`))
            .map((name) => ({
              EntityDefinition: { QualifiedApiName: name },
              QualifiedApiName: 'Email',
              ComplianceGroup: 'PII',
            })),
        };
      },
    };

    const { plan, template } = await planAutomaticTemplate(
      conn,
      new PIIDetector(),
      { orgId: 'org-1' },
      ['Contact'],
      read,
    );

    expect(plan.objects).toEqual(['Contact']);
    expect(new Set(template.rules.map((r) => r.fieldPattern.split('.')[0]))).toEqual(
      new Set(['Contact']),
    );
    expect(asked.join(' ')).not.toContain("'User'");
  });

  it('says an object the org classifies whose classified fields are all hidden is masked in nothing, and why', async () => {
    const patient = {
      name: 'Patient__c',
      label: 'Patient',
      queryable: true,
      // Field-level security hides Code__c, the one field the org classifies.
      fields: [field('Id', 'id', { createable: false, updateable: false })],
    };
    const conn = {
      ...org(),
      describe: vi.fn(async (name: string) => (name === 'Patient__c' ? patient : DESCRIBES[name])),
      describeGlobal: vi.fn(async () => ({
        sobjects: [
          { name: 'Contact', queryable: true, updateable: true, layoutable: true },
          { name: 'Patient__c', queryable: true, updateable: true, layoutable: true },
          { name: 'Invoice__c', queryable: true, updateable: true, layoutable: true },
          { name: 'ContactHistory', queryable: true, updateable: false, layoutable: false },
        ],
      })),
    };
    const asked: string[] = [];
    const read: ToolingRead = {
      query: async (soql: string) => {
        asked.push(soql);
        // The search: Patient__c holds a field in HIPAA, Contact one in GDPR.
        if (soql.endsWith('ComplianceGroup != null')) {
          return {
            done: true,
            records: [
              { EntityDefinition: { QualifiedApiName: 'Patient__c' }, ComplianceGroup: 'HIPAA' },
              { EntityDefinition: { QualifiedApiName: 'Contact' }, ComplianceGroup: 'GDPR' },
            ],
          };
        }
        if (soql.endsWith('!= null')) return { done: true, records: [] };
        return {
          done: true,
          records: soql.includes("'Patient__c'")
            ? [
                {
                  EntityDefinition: { QualifiedApiName: 'Patient__c' },
                  QualifiedApiName: 'Code__c',
                  ComplianceGroup: 'HIPAA',
                },
              ]
            : [],
        };
      },
    };

    const { plan, template } = await planAutomaticTemplate(
      conn,
      new PIIDetector(),
      { orgId: 'org-1' },
      ['Contact'],
      read,
    );

    expect(plan.objects).toEqual(['Contact', 'Patient__c']);
    expect(template.rules.map((r) => r.fieldPattern)).not.toContain('Patient__c.Code__c');
    // No rule touches it: not said masked, but masked in nothing, and why.
    expect(plan.classifiedObjects).toBeUndefined();
    expect(plan.classifiedObjectsUnmasked).toEqual([
      { objectApiName: 'Patient__c', reason: 'hidden' },
    ]);
    expect(plan.hidden).toContainEqual({ objectApiName: 'Patient__c', fieldApiName: 'Code__c' });
  });

  it('names the objects a run names, and searches nothing more', async () => {
    const conn = { ...org(), describeGlobal: vi.fn() };
    const { plan } = await planAutomaticTemplate(
      conn,
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Contact'] },
      ['Contact'],
      tooling(),
    );
    expect(conn.describeGlobal).not.toHaveBeenCalled();
    expect(plan.classifiedObjects).toBeUndefined();
  });

  it('says the search the org refused, and masks the shipped objects', async () => {
    const conn = {
      ...org(),
      describeGlobal: vi.fn(async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED');
      }),
    };
    const { plan } = await planAutomaticTemplate(
      conn,
      new PIIDetector(),
      { orgId: 'org-1' },
      ['Contact'],
      tooling(),
    );
    expect(plan.objects).toEqual(['Contact']);
    expect(plan.classifiedObjectsUnread).toBe('REQUEST_LIMIT_EXCEEDED');
  });

  describe('in an org whose search finds no object', () => {
    /** The plan of a run that names no object, the org listing each field of `listed` it is asked of. */
    async function planned(listed: readonly string[]) {
      const conn = {
        ...org(),
        describeGlobal: vi.fn(async () => ({
          sobjects: ['Contact', 'Patient__c'].map((name) => ({
            name,
            queryable: true,
            updateable: true,
            layoutable: true,
          })),
        })),
      };
      const read: ToolingRead = {
        query: async (soql: string) => ({
          done: true,
          records: noFieldClassified(soql).records.filter((row) =>
            listed.includes(
              (row as { EntityDefinition: { QualifiedApiName: string } }).EntityDefinition
                .QualifiedApiName,
            ),
          ),
        }),
      };
      const { plan } = await planAutomaticTemplate(
        conn,
        new PIIDetector(),
        { orgId: 'org-1' },
        ['Contact', 'Case'],
        read,
      );
      return plan;
    }

    it('takes it as not searched when the org lists no field of any object asked by name', async () => {
      const plan = await planned([]);
      expect(plan.classificationRefused.map((o) => o.objectApiName)).toEqual(['Contact', 'Case']);
      expect(plan.classifiedObjectsUnread).toBe(NO_FIELD_FOUND);
    });

    it('takes it as answered once the org lists the fields of one', async () => {
      const plan = await planned(['Contact']);
      expect(plan.classificationRefused.map((o) => o.objectApiName)).toEqual(['Case']);
      expect(plan.classifiedObjectsUnread).toBeUndefined();
    });
  });

  it('says a resume masks with the rules kept where the run stopped', () => {
    const { template, plan } = frozenAutomaticTemplate([
      { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
      { fieldPattern: 'Lead.Email', ruleType: 'fake', description: '' },
    ]);
    expect(template.rules).toHaveLength(2);
    expect(plan).toMatchObject({ objects: ['Contact', 'Lead'], frozen: true });
  });
});
