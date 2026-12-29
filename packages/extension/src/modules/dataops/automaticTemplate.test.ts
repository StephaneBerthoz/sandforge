import { describe, expect, it, vi } from 'vitest';
import { AUTO_PERSONAL_TEMPLATE_ID } from '@sandforge/shared';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';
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

const DESCRIBES: Record<string, unknown> = {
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

  it('masks, with no object named, the objects of the templates that ship', () => {
    expect(defaultAutomaticObjects(ANONYMIZATION_TEMPLATES)).toEqual([
      'Contact',
      'Lead',
      'Account',
      'Opportunity',
      'Case',
    ]);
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

  it('says a resume masks with the rules kept where the run stopped', () => {
    const { template, plan } = frozenAutomaticTemplate([
      { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
      { fieldPattern: 'Lead.Email', ruleType: 'fake', description: '' },
    ]);
    expect(template.rules).toHaveLength(2);
    expect(plan).toMatchObject({ objects: ['Contact', 'Lead'], frozen: true });
  });
});
