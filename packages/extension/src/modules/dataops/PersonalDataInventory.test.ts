import { describe, it, expect, vi } from 'vitest';
import { PII_SAMPLE_SIZE } from '@sandforge/shared';
import type { PiiInventoryObjectScan } from '@sandforge/shared';

import { VERSION_FILTER_REFUSAL } from '../../test/memoryKnowledgeOrg.js';
import { orgError } from '../../test/memoryRemovalOrg.js';
import { describesNoField } from '../../core/metadata/describesNoField.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import type { ToolingPage, ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import { inventoryPersonalData, SAMPLE_FIELDS_PER_QUERY } from './PersonalDataInventory.js';
import { prepareErasure } from './SubjectErasure.js';

/** A contact describe: an email, a phone, a text field, a flag, a lookup. */
const contactDescribe = {
  name: 'Contact',
  label: 'Contact',
  queryable: true,
  fields: [
    { name: 'Id', label: 'Contact ID', type: 'id', filterable: true },
    { name: 'Name', label: 'Full Name', type: 'string', nameField: true, filterable: true },
    { name: 'Email', label: 'Email', type: 'email', filterable: true, updateable: true },
    { name: 'MobilePhone', label: 'Mobile', type: 'phone', filterable: true, updateable: true },
    { name: 'Description', label: 'Notes', type: 'textarea', filterable: false, updateable: true },
    { name: 'HasOptedOutOfEmail', label: 'Email Opt Out', type: 'boolean', filterable: true },
    { name: 'AccountId', label: 'Account ID', type: 'reference', filterable: true },
  ],
};

/** Three sampled contacts: two with an email, none with a mobile, one note quoting an address. */
const sampled = [
  { Id: '003000000000003AAA', Email: 'a@example.com', MobilePhone: null, Description: 'Call back' },
  { Id: '003000000000002AAA', Email: 'b@example.com', MobilePhone: '', Description: null },
  {
    Id: '003000000000001AAA',
    Email: null,
    MobilePhone: null,
    Description: 'Forwarded to c@example.com',
  },
];

function org(records: unknown[] = sampled) {
  const query = vi.fn(async (soql: string) => {
    if (soql.startsWith('SELECT Id')) return { totalSize: records.length, records };
    throw new Error(`unexpected query: ${soql}`);
  });
  return { describe: vi.fn(async () => contactDescribe), query };
}

describe('inventoryPersonalData', () => {
  it('samples the newest articles of an org that reads them by one status at a time', async () => {
    const query = vi.fn(async (soql: string) => {
      const status = / WHERE PublishStatus = '(\w+)' ORDER BY Id DESC LIMIT /.exec(soql)?.[1];
      if (!status) throw orgError(VERSION_FILTER_REFUSAL.errorCode, VERSION_FILTER_REFUSAL.message);
      const records = status === 'Online' ? sampled : [];
      return { totalSize: records.length, records };
    });
    const describe = async () => ({ ...contactDescribe, name: 'Knowledge__kav' });

    const { objects } = await inventoryPersonalData({ describe, query }, new PIIDetector(), {
      orgId: 'org-1',
      objects: ['Knowledge__kav'],
    });

    expect(objects[0]).toMatchObject({ status: 'scanned', sampled: 3 });
  });

  it('says of the emails that a rule reaches the drafts alone, and nothing of an object whose records change', async () => {
    const describe = async (name: string) => ({ ...contactDescribe, name });
    const { query } = org();
    const { objects } = await inventoryPersonalData({ describe, query }, new PIIDetector(), {
      orgId: 'org-1',
      objects: ['EmailMessage', 'Contact'],
    });

    expect(objects[0]).toHaveProperty('neverChanged', true);
    expect(objects[1]).not.toHaveProperty('neverChanged');
  });

  it('lists, asked for everything, the name parts, the address parts and the long text the detector leaves, each with its rule', async () => {
    const fields = [
      ...contactDescribe.fields,
      { name: 'LastName', label: 'Last Name', type: 'string', updateable: true },
      { name: 'Suffix', label: 'Suffix', type: 'string', updateable: true, nillable: true },
      {
        name: 'MailingCity',
        label: 'Mailing City',
        type: 'string',
        updateable: true,
        nillable: true,
        compoundFieldName: 'MailingAddress',
      },
      { name: 'Notes__c', label: 'Notes', type: 'textarea', updateable: true, nillable: true },
    ];
    const conn = {
      describe: vi.fn(async () => ({ ...contactDescribe, fields })),
      query: org().query,
    };

    const standard = await inventoryPersonalData(conn, new PIIDetector(), {
      orgId: 'org-1',
      objects: ['Contact'],
    });
    const everything = await inventoryPersonalData(conn, new PIIDetector(), {
      orgId: 'org-1',
      objects: ['Contact'],
      everything: true,
    });

    const namesOf = (r: typeof standard): string[] =>
      (r.objects[0] as PiiInventoryObjectScan).fields.map((f) => f.fieldApiName).sort();
    for (const left of ['Suffix', 'MailingCity', 'Notes__c']) {
      expect(namesOf(standard)).not.toContain(left);
    }
    expect(namesOf(everything)).toEqual(
      [...namesOf(standard), 'Suffix', 'MailingCity', 'Notes__c'].sort(),
    );
    const byName = Object.fromEntries(
      (everything.objects[0] as PiiInventoryObjectScan).fields.map((f) => [f.fieldApiName, f]),
    );
    expect(byName.Suffix.suggestedRule).toEqual({ ruleType: 'fake' });
    expect(byName.MailingCity.suggestedRule).toEqual({ ruleType: 'fake' });
    expect(byName.Notes__c.suggestedRule).toEqual({ ruleType: 'redact' });
  });

  it('lists, asked for nothing more, every field an erasure of the same records writes over', async () => {
    const written = { updateable: true, createable: true, nillable: true };
    const whole = { type: 'double', precision: 18, scale: 0, ...written };
    const fields = [
      ...contactDescribe.fields,
      { name: 'LastName', label: 'Last Name', type: 'string', updateable: true },
      { name: 'Mobile__c', label: 'Mobile', ...whole },
      { name: 'NIR__c', label: 'NIR', ...whole },
      { name: 'Compte_Bancaire__c', label: 'Compte bancaire', ...whole },
      { name: 'Tel__c', label: 'Tel', type: 'string', length: 40, ...written },
      { name: 'Telefono__c', label: 'Teléfono', type: 'string', length: 40, ...written },
      { name: 'Has_Disability__c', label: 'Has Disability', type: 'boolean', updateable: true },
      { name: 'Mobile_Usage__c', label: 'Mobile Usage', ...whole },
      { name: 'Handy_Tip__c', label: 'Handy Tip', type: 'string', length: 40, ...written },
    ];
    const records = [
      {
        Id: '003000000000002AAA',
        Email: 'a@example.com',
        Mobile__c: 33612345678,
        NIR__c: null,
        Tel__c: 'see Mrs Martin',
        Has_Disability__c: true,
      },
      { Id: '003000000000001AAA', Mobile__c: 33612345679, NIR__c: null, Has_Disability__c: false },
    ];
    const described = { ...contactDescribe, updateable: true, fields };
    const conn = {
      describe: vi.fn(async () => described),
      describeGlobal: vi.fn(async () => ({ sobjects: [] })),
      query: vi.fn(async (_soql: string) => ({ totalSize: records.length, records })),
    };
    const detector = new PIIDetector();

    const { objects } = await inventoryPersonalData(conn, detector, {
      orgId: 'org-1',
      objects: ['Contact'],
    });
    const listed = Object.fromEntries(
      (objects[0] as PiiInventoryObjectScan).fields.map((f) => [f.fieldApiName, f]),
    );

    const erasure = await prepareErasure(conn, detector, 'anonymize', [
      { objectApiName: 'Contact', ids: records.map((r) => r.Id) },
    ]);
    const overwritten = erasure.flatMap((o) => (o.erased ?? []).map(({ field }) => field.name));
    expect(overwritten).toEqual(
      expect.arrayContaining(['Mobile__c', 'NIR__c', 'Tel__c', 'Has_Disability__c']),
    );
    expect(Object.keys(listed)).toEqual(expect.arrayContaining(overwritten));

    expect(listed.Mobile__c).toMatchObject({ pattern: 'phone', detectedBy: 'name', filled: 2 });
    expect(listed.NIR__c).toMatchObject({ pattern: 'national_id', filled: 0 });
    expect(listed.Compte_Bancaire__c).toMatchObject({ pattern: 'bank_account' });
    expect(listed.Tel__c).toMatchObject({ pattern: 'phone', filled: 1 });
    expect(listed.Telefono__c).toMatchObject({ pattern: 'phone', filled: 0 });
    expect(listed.Has_Disability__c).toMatchObject({ pattern: 'personal_checkbox', filled: 1 });
    expect(Object.keys(listed)).not.toContain('Handy_Tip__c');
    expect(Object.keys(listed)).not.toContain('Mobile_Usage__c');
    // The rule a template drawn from it gives each.
    expect(listed.Mobile__c.suggestedRule).toEqual({ ruleType: 'nullify' });
    expect(listed.Tel__c.suggestedRule).toEqual({ ruleType: 'preserve_format' });
    expect(listed.Has_Disability__c.suggestedRule).toEqual({ ruleType: 'nullify' });
  });

  it('names the fields the detector finds and counts how many sampled records fill them', async () => {
    const conn = org();

    const result = await inventoryPersonalData(conn, new PIIDetector(), {
      orgId: 'org-1',
      objects: ['Contact'],
    });

    const contact = result.objects[0] as PiiInventoryObjectScan;
    expect(contact.status).toBe('scanned');
    expect(contact.sampled).toBe(3);
    const byName = Object.fromEntries(contact.fields.map((f) => [f.fieldApiName, f]));
    expect(byName.Email).toMatchObject({ filled: 2, classification: 'PII', searchedFor: 'email' });
    // Named from its type, empty on every record sampled: shown, as zero.
    expect(byName.MobilePhone).toMatchObject({ filled: 0, searchedFor: 'phone' });
    // Named from its values alone: one of the three holds an address.
    expect(byName.Description).toMatchObject({ detectedBy: 'content', filled: 2, matched: 1 });
    expect(byName.HasOptedOutOfEmail).toBeUndefined();
    expect(contact.nameField).toEqual({ fieldApiName: 'Name', label: 'Full Name' });
  });

  it('counts the records whose IBAN holds its check, never a code of its shape', async () => {
    const conn = org([
      { Id: '003000000000001AAA', Description: 'Refund to DE89370400440532013000' },
      { Id: '003000000000002AAA', Description: 'Mistyped DE89370400440532013001' },
      { Id: '003000000000003AAA', Description: 'Part GB29NWBK60161331926818X' },
    ]);

    const result = await inventoryPersonalData(conn, new PIIDetector(), {
      orgId: 'org-1',
      objects: ['Contact'],
    });

    const contact = result.objects[0] as PiiInventoryObjectScan;
    const description = contact.fields.find((f) => f.fieldApiName === 'Description');
    expect(description).toMatchObject({ pattern: 'iban_content', filled: 3, matched: 1 });
  });

  it('says the rule a masking template would give each field it lists, and none where a run cannot write it', async () => {
    const result = await inventoryPersonalData(
      {
        describe: vi.fn(async () => ({
          ...contactDescribe,
          fields: [
            ...contactDescribe.fields,
            {
              name: 'Birthdate',
              label: 'Birthdate',
              type: 'date',
              updateable: true,
              nillable: true,
            },
            { name: 'Email_Copy__c', label: 'Email copy', type: 'email', calculated: true },
          ],
        })),
        query: org().query,
      },
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Contact'] },
    );

    const byName = Object.fromEntries(
      (result.objects[0] as PiiInventoryObjectScan).fields.map((f) => [f.fieldApiName, f]),
    );
    expect(byName.Email?.suggestedRule).toEqual({ ruleType: 'fake' });
    expect(byName.Birthdate?.suggestedRule).toEqual({ ruleType: 'nullify' });
    // Computed by the org: listed, and given no rule a run would be refused for.
    expect(byName.Email_Copy__c).toBeDefined();
    expect(byName.Email_Copy__c?.suggestedRule).toBeUndefined();
  });

  it('puts the fields the sample confirms before those it leaves empty', async () => {
    const result = await inventoryPersonalData(org(), new PIIDetector(), {
      orgId: 'org-1',
      objects: ['Contact'],
    });

    const filled = (result.objects[0] as PiiInventoryObjectScan).fields.map((f) => f.filled);
    expect(filled).toEqual([...filled].sort((a, b) => b - a));
  });

  it('reads a bounded sample, the last records by Id, and says the bound', async () => {
    const conn = org();

    const result = await inventoryPersonalData(conn, new PIIDetector(), {
      orgId: 'org-1',
      objects: ['Contact'],
    });

    expect(result.sampleSize).toBe(PII_SAMPLE_SIZE);
    const [soql] = conn.query.mock.calls[0];
    expect(soql).toMatch(new RegExp(`ORDER BY Id DESC LIMIT ${PII_SAMPLE_SIZE}$`));
    // Text fields and the fields the detector named — not the flag, not the lookup.
    expect(soql).toContain('Description');
    expect(soql).not.toContain('HasOptedOutOfEmail');
    expect(soql).not.toContain('AccountId');
  });

  it('reads a wide object in several queries and puts each record back together', async () => {
    const wide = {
      ...contactDescribe,
      fields: [
        ...contactDescribe.fields,
        ...Array.from({ length: SAMPLE_FIELDS_PER_QUERY }, (_, i) => ({
          name: `Text${i}__c`,
          label: `Text ${i}`,
          type: 'string',
          filterable: true,
          updateable: true,
        })),
      ],
    };
    const query = vi.fn(async (soql: string) => {
      const record: Record<string, unknown> = { Id: '003000000000001AAA' };
      if (soql.includes('Email')) record.Email = 'a@example.com';
      if (soql.includes(`Text${SAMPLE_FIELDS_PER_QUERY - 1}__c`)) {
        record[`Text${SAMPLE_FIELDS_PER_QUERY - 1}__c`] = 'reach me at 06 12 34 56 78';
      }
      return { totalSize: 1, records: [record] };
    });

    const result = await inventoryPersonalData(
      { describe: async () => wide, query },
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Contact'] },
    );

    expect(query).toHaveBeenCalledTimes(2);
    const contact = result.objects[0] as PiiInventoryObjectScan;
    expect(contact.sampled).toBe(1);
    const names = contact.fields.map((f) => f.fieldApiName);
    expect(names).toContain('Email');
    expect(names).toContain(`Text${SAMPLE_FIELDS_PER_QUERY - 1}__c`);
  });

  it('keeps what names and types say when the org refuses the sample, and says why', async () => {
    const conn = {
      describe: vi.fn(async () => contactDescribe),
      query: vi.fn(async () => {
        throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
      }),
    };

    const result = await inventoryPersonalData(conn, new PIIDetector(), {
      orgId: 'org-1',
      objects: ['Contact'],
    });

    const contact = result.objects[0] as PiiInventoryObjectScan;
    expect(contact.sampleError).toContain('QUERY_TIMEOUT');
    expect(contact.sampled).toBe(0);
    expect(contact.fields.map((f) => f.fieldApiName)).toEqual(
      expect.arrayContaining(['Email', 'MobilePhone']),
    );
  });

  it('fails one object the org will not describe, and reads the others', async () => {
    const conn = {
      describe: vi.fn(async (name: string) => {
        if (name === 'Nope__c') throw new Error('INVALID_TYPE: sObject type is not supported.');
        return contactDescribe;
      }),
      query: vi.fn(async () => ({ totalSize: 0, records: [] })),
    };

    const result = await inventoryPersonalData(conn, new PIIDetector(), {
      orgId: 'org-1',
      objects: ['Nope__c', 'Contact'],
    });

    expect(result.objects[0]).toEqual({
      status: 'failed',
      objectApiName: 'Nope__c',
      message: 'INVALID_TYPE: sObject type is not supported.',
    });
    expect(result.objects[1].status).toBe('scanned');
  });

  it('fails an object the org describes without a field, never said to hold nothing personal', async () => {
    const query = vi.fn(async () => ({ totalSize: 0, records: [] }));
    const result = await inventoryPersonalData(
      { describe: async () => ({ ...contactDescribe, fields: [] }), query },
      new PIIDetector(),
      { orgId: 'org-1', objects: ['Contact'] },
    );

    expect(result.objects).toEqual([
      { status: 'failed', objectApiName: 'Contact', message: describesNoField('Contact') },
    ]);
    expect(query).not.toHaveBeenCalled();
  });

  it('hands back counts, never a value it read', async () => {
    const result = await inventoryPersonalData(org(), new PIIDetector(), {
      orgId: 'org-1',
      objects: ['Contact'],
    });

    const sent = JSON.stringify(result);
    expect(sent).not.toContain('example.com');
    expect(sent).not.toContain('Call back');
    expect(sent).not.toContain('003000000000001AAA');
  });

  describe('with the org classification', () => {
    /** Contact with a custom field of a neutral name, which the detector does not name. */
    const classifiedDescribe = {
      ...contactDescribe,
      fields: [
        ...contactDescribe.fields,
        { name: 'Reference__c', label: 'Reference', type: 'string', updateable: true },
        { name: 'Flagged__c', label: 'Flagged', type: 'boolean', updateable: true },
      ],
    };
    const records = sampled.map((r, i) => ({ ...r, Reference__c: i === 0 ? 'R-1' : null }));

    /** The org's Tooling reads, answering FieldDefinition from `rows` or refusing with `refusal`. */
    function tooling(
      rows: Array<Record<string, unknown>>,
      refusal?: Error,
    ): ToolingRead & { asked: string[] } {
      const asked: string[] = [];
      return {
        asked,
        query: async (soql: string): Promise<ToolingPage> => {
          asked.push(soql);
          if (refusal) throw refusal;
          return { done: true, records: rows };
        },
      };
    }

    function classifiedOrg() {
      return {
        describe: vi.fn(async () => classifiedDescribe),
        query: vi.fn(async () => ({ totalSize: records.length, records })),
      };
    }

    it('lists a field the org classifies though the detector does not name it, with its groups', async () => {
      const read = tooling([
        { QualifiedApiName: 'Reference__c', ComplianceGroup: 'GDPR' },
        {
          QualifiedApiName: 'Email',
          ComplianceGroup: 'PII;GDPR',
          SecurityClassification: 'Restricted',
        },
        { QualifiedApiName: 'Flagged__c', ComplianceGroup: 'GDPR' },
      ]);

      const result = await inventoryPersonalData(
        classifiedOrg(),
        new PIIDetector(),
        { orgId: 'org-1', objects: ['Contact'] },
        undefined,
        read,
      );

      expect(result.classificationRequests).toBe(1);
      expect(read.asked).toHaveLength(1);
      const contact = result.objects[0] as PiiInventoryObjectScan;
      const byName = Object.fromEntries(contact.fields.map((f) => [f.fieldApiName, f]));
      expect(byName.Reference__c).toMatchObject({
        detectedBy: 'classification',
        classification: 'PII',
        filled: 1,
        orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
      });
      // Detected and classified: both are said.
      expect(byName.Email).toMatchObject({
        detectedBy: 'name',
        orgClassification: {
          complianceGroups: ['PII', 'GDPR'],
          sensitivityLevel: 'Restricted',
        },
      });
      // An erasure in place unticks it.
      expect(byName.Flagged__c).toMatchObject({ detectedBy: 'classification' });
      expect(contact.classificationError).toBeUndefined();
    });

    it('lists a checkbox the org classifies, how many records tick it and the rule that unticks it, asked for everything or not', async () => {
      const ticked = records.map((r, i) => ({ ...r, Flagged__c: i === 0 }));
      const org = classifiedOrg();
      org.query.mockResolvedValue({ totalSize: ticked.length, records: ticked });
      const read = (everything: boolean) =>
        inventoryPersonalData(
          org,
          new PIIDetector(),
          { orgId: 'org-1', objects: ['Contact'], everything },
          undefined,
          tooling([{ QualifiedApiName: 'Flagged__c', ComplianceGroup: 'GDPR' }]),
        );
      const flagged = async (everything: boolean) => {
        const [object] = (await read(everything)).objects;
        return object.status === 'scanned'
          ? object.fields.find((f) => f.fieldApiName === 'Flagged__c')
          : undefined;
      };
      for (const everything of [true, false]) {
        expect(await flagged(everything), String(everything)).toMatchObject({
          detectedBy: 'classification',
          filled: 1,
          suggestedRule: { ruleType: 'nullify' },
        });
      }
    });

    it('says the org refused the read, and lists what the detector names alone', async () => {
      const read = tooling(
        [],
        new Error('INSUFFICIENT_ACCESS: View Setup and Configuration is required'),
      );

      const result = await inventoryPersonalData(
        classifiedOrg(),
        new PIIDetector(),
        { orgId: 'org-1', objects: ['Contact'] },
        undefined,
        read,
      );

      const contact = result.objects[0] as PiiInventoryObjectScan;
      expect(contact.status).toBe('scanned');
      expect(contact.classificationError).toMatch(/View Setup/);
      const names = contact.fields.map((f) => f.fieldApiName);
      expect(names).toContain('Email');
      expect(names).not.toContain('Reference__c');
    });

    it('names apart a field the org classifies that the connected user cannot see', async () => {
      // Field-level security hides it: the describe leaves it out.
      const read = tooling([
        { QualifiedApiName: 'Reference__c', ComplianceGroup: 'GDPR' },
        { QualifiedApiName: 'Secret__c', ComplianceGroup: 'PII;GDPR' },
      ]);

      const result = await inventoryPersonalData(
        classifiedOrg(),
        new PIIDetector(),
        { orgId: 'org-1', objects: ['Contact'] },
        undefined,
        read,
      );

      const contact = result.objects[0] as PiiInventoryObjectScan;
      expect(contact.hiddenClassified).toEqual([
        {
          fieldApiName: 'Secret__c',
          orgClassification: { complianceGroups: ['PII', 'GDPR'], classification: 'PII' },
        },
      ]);
      expect(contact.fields.map((f) => f.fieldApiName)).not.toContain('Secret__c');
    });

    it('says nothing hidden when every classified field shows', async () => {
      const read = tooling([{ QualifiedApiName: 'Reference__c', ComplianceGroup: 'GDPR' }]);
      const result = await inventoryPersonalData(
        classifiedOrg(),
        new PIIDetector(),
        { orgId: 'org-1', objects: ['Contact'] },
        undefined,
        read,
      );
      expect((result.objects[0] as PiiInventoryObjectScan).hiddenClassified).toBeUndefined();
    });

    it('hands back the groups and the level, never a value it read', async () => {
      const read = tooling([{ QualifiedApiName: 'Reference__c', ComplianceGroup: 'GDPR' }]);
      const result = await inventoryPersonalData(
        classifiedOrg(),
        new PIIDetector(),
        { orgId: 'org-1', objects: ['Contact'] },
        undefined,
        read,
      );
      expect(JSON.stringify(result)).not.toContain('R-1');
    });
  });
});
