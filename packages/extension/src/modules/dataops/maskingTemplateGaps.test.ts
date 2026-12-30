import { describe, expect, it, vi } from 'vitest';
import { COMPLIANCE_MAX_OBJECTS } from '@sandforge/shared';
import type { MaskingTemplateGapScan } from '@sandforge/shared';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import { ANONYMIZATION_TEMPLATES } from '../../bridge/templates/anonymizationTemplates.js';
import { readTemplateGaps } from './maskingTemplateGaps.js';

/** A writable, nillable field of a describe. */
function field(name: string, type: string, extra: Record<string, unknown> = {}) {
  return { name, label: name, type, updateable: true, createable: true, nillable: true, ...extra };
}

/** What an org of contacts, leads and accounts describes; `persons` adds person accounts. */
function describes(persons = false): Record<string, unknown> {
  return {
    Contact: {
      name: 'Contact',
      label: 'Contact',
      queryable: true,
      fields: [
        field('Id', 'id', { updateable: false }),
        field('FirstName', 'string'),
        field('LastName', 'string', { nillable: false }),
        field('Email', 'email'),
        field('Phone', 'phone'),
        field('MobilePhone', 'phone'),
        field('Birthdate', 'date'),
        field('MailingStreet', 'textarea'),
        field('MailingCity', 'string'),
        field('MailingPostalCode', 'string'),
        field('Email_Copy__c', 'email', { calculated: true, updateable: false }),
      ],
    },
    Lead: {
      name: 'Lead',
      label: 'Lead',
      queryable: true,
      fields: [
        field('Id', 'id', { updateable: false }),
        field('FirstName', 'string'),
        field('LastName', 'string', { nillable: false }),
        field('Email', 'email'),
        field('Phone', 'phone'),
        field('MobilePhone', 'phone'),
        field('Street', 'textarea'),
      ],
    },
    Account: {
      name: 'Account',
      label: 'Account',
      queryable: true,
      fields: [
        field('Id', 'id', { updateable: false }),
        field('Name', 'string', { nameField: true }),
        field('Phone', 'phone'),
        field('BillingStreet', 'textarea'),
        ...(persons
          ? [
              field('IsPersonAccount', 'boolean', { updateable: false }),
              field('PersonEmail', 'email'),
              field('PersonMobilePhone', 'phone'),
              field('PersonBirthdate', 'date'),
            ]
          : []),
      ],
    },
  };
}

/** An org answering those describes, and a sample with nothing in it. */
function org(persons = false) {
  const known = describes(persons);
  return {
    describe: vi.fn(async (name: string) => {
      const described = known[name];
      if (!described) throw new Error(`The requested resource does not exist: ${name}`);
      return described;
    }),
    query: vi.fn(async () => ({ totalSize: 0, records: [] })),
  };
}

const GDPR = ANONYMIZATION_TEMPLATES.find((t) => t.id === 'tpl-gdpr-standard')!;
const CCPA = ANONYMIZATION_TEMPLATES.find((t) => t.id === 'tpl-ccpa-california')!;

/** The uncovered fields of each object read, by name. */
function uncoveredOf(gaps: Awaited<ReturnType<typeof readTemplateGaps>>): Record<string, string[]> {
  return Object.fromEntries(
    gaps.objects
      .filter((o): o is MaskingTemplateGapScan => o.status === 'scanned')
      .map((o) => [o.objectApiName, o.uncovered.map((f) => f.fieldApiName)]),
  );
}

describe('readTemplateGaps', () => {
  it('names the personal fields of each object the template masks that no rule of it masks', async () => {
    const gaps = await readTemplateGaps(org(), new PIIDetector(), {
      orgId: 'org-1',
      template: GDPR,
    });

    const uncovered = uncoveredOf(gaps);
    expect(uncovered.Contact).toEqual(
      expect.arrayContaining(['MobilePhone', 'Birthdate', 'Email_Copy__c']),
    );
    expect(uncovered.Contact).not.toContain('Email');
    expect(uncovered.Contact).not.toContain('FirstName');
    expect(uncovered.Lead).toEqual(['MobilePhone']);
    expect(gaps.notRead).toEqual([]);
    // The objects in the order the template's rules first name them.
    expect(gaps.objects.map((o) => o.objectApiName)).toEqual(['Contact', 'Lead', 'Account']);
  });

  it('leaves to GDPR Complete only what no rule of it names, Case read with the others', async () => {
    const complete = ANONYMIZATION_TEMPLATES.find((t) => t.id === 'tpl-gdpr-complete');
    expect(complete).toBeDefined();
    if (!complete) return;

    const gaps = await readTemplateGaps(org(), new PIIDetector(), {
      orgId: 'org-1',
      template: complete,
    });

    const uncovered = uncoveredOf(gaps);
    // The mobile phone and the birthdate GDPR Standard leaves have their rule here.
    expect(uncovered.Contact).toEqual(['Email_Copy__c']);
    expect(uncovered.Lead).toEqual([]);
    expect(gaps.objects.map((o) => o.objectApiName)).toEqual([
      'Contact',
      'Lead',
      'Account',
      'Case',
    ]);
    expect(gaps.proposed).toEqual([]);
  });

  it('names the parts of an address no rule masks, which no detector finds, a person account’s among them', async () => {
    const known = describes(true);
    const withParts = (object: string, ...parts: Array<ReturnType<typeof field>>) => {
      const described = known[object] as { fields: unknown[] };
      described.fields.push(...parts);
    };
    withParts(
      'Contact',
      field('MailingState', 'string'),
      field('MailingCountry', 'string'),
      field('MailingLatitude', 'double'),
      field('MailingGeocodeAccuracy', 'picklist'),
    );
    withParts('Account', field('PersonMailingCountry', 'string'));
    const conn = {
      describe: vi.fn(async (name: string) => known[name]),
      query: vi.fn(async (soql: string) =>
        soql.includes('MailingLatitude')
          ? { totalSize: 1, records: [{ Id: '003000000000001AAA', MailingLatitude: 48.8566 }] }
          : { totalSize: 0, records: [] },
      ),
    };

    const gaps = await readTemplateGaps(conn, new PIIDetector(), {
      orgId: 'org-1',
      template: GDPR,
      objects: ['Contact', 'Account'],
    });

    const uncovered = uncoveredOf(gaps);
    expect(uncovered.Contact).toEqual(
      expect.arrayContaining(['MailingState', 'MailingCountry', 'MailingLatitude']),
    );
    expect(uncovered.Contact).not.toContain('MailingGeocodeAccuracy');
    // Its rule masks it: no part of the address left.
    expect(uncovered.Contact).not.toContain('MailingCity');
    expect(uncovered.Account).toContain('PersonMailingCountry');
    const contact = gaps.objects[0] as MaskingTemplateGapScan;
    expect(contact.uncovered.find((f) => f.fieldApiName === 'MailingLatitude')?.filled).toBe(1);
    expect(gaps.proposed).toEqual(
      expect.arrayContaining([
        { fieldPattern: 'Contact.MailingLatitude', ruleType: 'nullify' },
        { fieldPattern: 'Contact.MailingCountry', ruleType: 'nullify' },
      ]),
    );
  });

  it('proposes a rule for each field it leaves that a run can write, and none for the others', async () => {
    const gaps = await readTemplateGaps(org(), new PIIDetector(), {
      orgId: 'org-1',
      template: GDPR,
    });

    expect(gaps.proposed).toEqual(
      expect.arrayContaining([
        { fieldPattern: 'Contact.MobilePhone', ruleType: 'fake' },
        { fieldPattern: 'Contact.Birthdate', ruleType: 'nullify' },
        { fieldPattern: 'Lead.MobilePhone', ruleType: 'fake' },
      ]),
    );
    // Computed by the org: named, and given no rule a run would be refused for.
    expect(gaps.proposed.map((rule) => rule.fieldPattern)).not.toContain('Contact.Email_Copy__c');
    expect(gaps.templateId).toBe('tpl-gdpr-standard');
  });

  it('reads the person accounts a template of contacts masks, and counts what its run covers there', async () => {
    const gaps = await readTemplateGaps(org(true), new PIIDetector(), {
      orgId: 'org-1',
      template: CCPA,
    });

    expect(gaps.objects.map((o) => o.objectApiName)).toEqual(['Contact', 'Lead', 'Account']);
    const account = uncoveredOf(gaps).Account;
    // Masked on a person account by the CCPA rules of Contact, or by the run's own detection.
    expect(account).not.toContain('PersonEmail');
    expect(account).not.toContain('PersonMobilePhone');
    expect(account).not.toContain('PersonBirthdate');
    // Held by a person account too, and masked by no rule.
    expect(account).toContain('BillingStreet');
  });

  it("names the address of a contact's own on its person account, which the run leaves to the rules", async () => {
    const known = describes(true);
    (known.Account as { fields: unknown[] }).fields.push(
      field('Home_Address__Street__ps', 'textarea', { label: 'Home Address (Street)' }),
      field('Home_Address__StateCode__ps', 'picklist', { label: 'Home (State Code)' }),
      field('Home_City__pc', 'string', { label: 'Home City' }),
      field('Second_Address__pc', 'string', { label: 'Second Address' }),
    );
    const gaps = await readTemplateGaps(
      { describe: vi.fn(async (name: string) => known[name]), query: org(true).query },
      new PIIDetector(),
      { orgId: 'org-1', template: CCPA, objects: ['Account'] },
    );

    expect(uncoveredOf(gaps).Account).toEqual(
      expect.arrayContaining([
        'Home_Address__Street__ps',
        'Home_Address__StateCode__ps',
        'Home_City__pc',
      ]),
    );
    // Overwritten by the run's own detection, which reads its label.
    expect(uncoveredOf(gaps).Account).not.toContain('Second_Address__pc');
  });

  it('names on a person account what an erasure writes over and the run leaves: a text, a number, a checkbox, a field the org alone classifies', async () => {
    const known = describes(true);
    (known.Account as { fields: unknown[] }).fields.push(
      field('Tel__pc', 'string', { label: 'Tel' }),
      field('Telefono__pc', 'string', { label: 'Teléfono' }),
      // The detector reads a NIR in a text, not in a number.
      field('NIR__pc', 'double', { label: 'NIR', precision: 18, scale: 0 }),
      field('Has_Disability__pc', 'boolean', { label: 'Has Disability' }),
      field('Badge__pc', 'string', { label: 'Badge' }),
      field('SSN__pc', 'string', { label: 'SSN' }),
    );
    const tooling: ToolingRead = {
      // A person account's classification is its contact's.
      query: vi.fn(async (soql: string) => ({
        done: true,
        records: soql.includes("'Contact'")
          ? [{ QualifiedApiName: 'Badge__c', ComplianceGroup: 'GDPR' }]
          : [{ QualifiedApiName: 'Badge__pc' }],
      })),
    };
    const gaps = await readTemplateGaps(
      { describe: vi.fn(async (name: string) => known[name]), query: org(true).query },
      new PIIDetector(),
      { orgId: 'org-1', template: CCPA, objects: ['Account'] },
      undefined,
      tooling,
    );

    expect(uncoveredOf(gaps).Account).toEqual(
      expect.arrayContaining([
        'Tel__pc',
        'Telefono__pc',
        'NIR__pc',
        'Has_Disability__pc',
        'Badge__pc',
      ]),
    );
    // Overwritten by the run's own detection.
    expect(uncoveredOf(gaps).Account).not.toContain('SSN__pc');
  });

  it('leaves Account out of a template of contacts in an org without person accounts', async () => {
    const gaps = await readTemplateGaps(org(false), new PIIDetector(), {
      orgId: 'org-1',
      template: CCPA,
    });

    expect(gaps.objects.map((o) => o.objectApiName)).toEqual(['Contact', 'Lead']);
  });

  it('reads only the object asked for, as a run of one object masks it', async () => {
    const conn = org();
    const gaps = await readTemplateGaps(conn, new PIIDetector(), {
      orgId: 'org-1',
      template: GDPR,
      objects: ['lead'],
    });

    expect(gaps.objects.map((o) => o.objectApiName)).toEqual(['Lead']);
    expect(conn.describe.mock.calls.map(([name]) => name)).toEqual(['Lead']);
  });

  it('counts every request it sends to the org', async () => {
    const conn = org();
    const gaps = await readTemplateGaps(conn, new PIIDetector(), {
      orgId: 'org-1',
      template: GDPR,
    });

    expect(gaps.requests).toBe(conn.describe.mock.calls.length + conn.query.mock.calls.length);
    expect(gaps.requests).toBeGreaterThan(0);
  });

  it('says an object the org will not describe, and reads the others', async () => {
    const gaps = await readTemplateGaps(org(), new PIIDetector(), {
      orgId: 'org-1',
      template: {
        id: 'tpl-saved-1',
        rules: [
          { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
          { fieldPattern: 'Patient__c.Name', ruleType: 'fake', description: '' },
        ],
      },
    });

    expect(gaps.objects[1]).toMatchObject({ status: 'failed', objectApiName: 'Patient__c' });
    expect(gaps.objects[0]).toMatchObject({ status: 'scanned', objectApiName: 'Contact' });
  });

  it('reads as many objects as an inventory does, and names the others unread', async () => {
    const many = Array.from({ length: COMPLIANCE_MAX_OBJECTS + 2 }, (_, i) => ({
      fieldPattern: `Object${i}__c.Name`,
      ruleType: 'fake',
      description: '',
    }));
    const conn = org();
    const gaps = await readTemplateGaps(conn, new PIIDetector(), {
      orgId: 'org-1',
      template: { id: 'tpl-saved-2', rules: many },
    });

    expect(gaps.objects).toHaveLength(COMPLIANCE_MAX_OBJECTS);
    expect(gaps.notRead).toEqual([
      `Object${COMPLIANCE_MAX_OBJECTS}__c`,
      `Object${COMPLIANCE_MAX_OBJECTS + 1}__c`,
    ]);
  });

  it('names a field the org classifies as personal, its name neutral, and counts the Tooling read', async () => {
    const conn = org();
    const described = (await conn.describe('Contact')) as { fields: unknown[] };
    described.fields.push(field('Reference__c', 'string', { length: 40 }));
    conn.describe.mockClear();
    const tooling: ToolingRead = {
      query: vi.fn(async () => ({
        done: true,
        records: [{ QualifiedApiName: 'Reference__c', ComplianceGroup: 'GDPR' }],
      })),
    };

    const gaps = await readTemplateGaps(
      conn,
      new PIIDetector(),
      { orgId: 'org-1', template: GDPR, objects: ['Contact'] },
      undefined,
      tooling,
    );

    expect(uncoveredOf(gaps).Contact).toContain('Reference__c');
    expect(gaps.proposed).toContainEqual({
      fieldPattern: 'Contact.Reference__c',
      ruleType: 'fake',
    });
    expect(gaps.requests).toBe(conn.describe.mock.calls.length + conn.query.mock.calls.length + 1);
  });

  it('names apart a field the org classifies that field-level security hides, and proposes no rule for it', async () => {
    const tooling: ToolingRead = {
      query: vi.fn(async () => ({
        done: true,
        records: [
          { QualifiedApiName: 'Hidden_Ref__c', ComplianceGroup: 'GDPR' },
          // Hidden too, and named by a rule of the template: the run's refusal says it.
          { QualifiedApiName: 'Phone', ComplianceGroup: 'PII' },
        ],
      })),
    };
    const conn = org();
    const described = (await conn.describe('Contact')) as { fields: Array<{ name: string }> };
    described.fields.splice(
      described.fields.findIndex((f) => f.name === 'Phone'),
      1,
    );

    const gaps = await readTemplateGaps(
      conn,
      new PIIDetector(),
      { orgId: 'org-1', template: GDPR, objects: ['Contact'] },
      undefined,
      tooling,
    );

    const contact = gaps.objects[0];
    expect(contact?.status === 'scanned' && contact.hiddenClassified).toEqual([
      {
        fieldApiName: 'Hidden_Ref__c',
        orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
      },
    ]);
    expect(uncoveredOf(gaps).Contact).not.toContain('Hidden_Ref__c');
    expect(gaps.proposed.map((rule) => rule.fieldPattern)).not.toContain('Contact.Hidden_Ref__c');
  });

  it('says the org refused its classification, and names what the detector found', async () => {
    const tooling: ToolingRead = {
      query: vi.fn(async () => {
        throw new Error('INSUFFICIENT_ACCESS: View Setup and Configuration is required');
      }),
    };

    const gaps = await readTemplateGaps(
      org(),
      new PIIDetector(),
      { orgId: 'org-1', template: GDPR, objects: ['Contact'] },
      undefined,
      tooling,
    );

    const contact = gaps.objects[0];
    expect(contact?.status === 'scanned' && contact.classificationError).toContain(
      'View Setup and Configuration',
    );
    expect(uncoveredOf(gaps).Contact).toContain('MobilePhone');
  });
});
