import { describe, it, expect, vi } from 'vitest';

import { CHANGED_SINCE_SENT } from '../../core/common/changedSinceSent.js';
import { describesNoField } from '../../core/metadata/describesNoField.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import { archivingOrg } from '../../test/archivingOrg.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import { erasureWrittenOf, prepareErasure, runErasure } from './SubjectErasure.js';

/** A contact describe the connected user may edit and delete. */
const contactDescribe = {
  name: 'Contact',
  label: 'Contact',
  queryable: true,
  updateable: true,
  deletable: true,
  fields: [
    { name: 'Id', label: 'Contact ID', type: 'id', updateable: false },
    { name: 'Name', label: 'Full Name', type: 'string', nameField: true, updateable: false },
    { name: 'FirstName', label: 'First Name', type: 'string', updateable: true, nillable: true },
    { name: 'LastName', label: 'Last Name', type: 'string', updateable: true, nillable: false },
    { name: 'Email', label: 'Email', type: 'email', updateable: true, nillable: true },
    {
      name: 'AssistantPhone',
      label: 'Asst. Phone',
      type: 'phone',
      updateable: true,
      nillable: true,
    },
    { name: 'Title', label: 'Title', type: 'string', updateable: true, nillable: true },
  ],
  childRelationships: [
    { childSObject: 'Task', field: 'WhoId', cascadeDelete: true },
    { childSObject: 'ContactHistory', field: 'ContactId', cascadeDelete: true },
    { childSObject: 'Case', field: 'ContactId', cascadeDelete: false },
  ],
};

/** Two contacts found by a search, one with an assistant's number and one without. */
const found = [
  {
    Id: '003000000000001AAA',
    FirstName: 'Jane',
    LastName: 'Doe',
    Email: 'jane@example.com',
    AssistantPhone: '+33 1 00 00 00 01',
    Title: 'Buyer',
  },
  {
    Id: '003000000000002AAA',
    FirstName: null,
    LastName: 'Doe',
    Email: 'jane.doe@example.com',
    AssistantPhone: null,
    Title: null,
  },
];

function org(describe: unknown = contactDescribe) {
  const update = vi.fn(async (_name: string, records: Array<Record<string, unknown>>) =>
    records.map((r) => ({ success: true, id: r.Id })),
  );
  const destroy = vi.fn(async (_name: string, ids: string[]): Promise<unknown[]> =>
    ids.map((id) => ({ success: true, id })),
  );
  const query = vi.fn(async (soql: string) => {
    if (soql.startsWith('SELECT COUNT() FROM Task')) return { totalSize: 3, records: [] };
    if (soql.startsWith('SELECT COUNT()')) return { totalSize: 0, records: [] };
    return { totalSize: found.length, records: found };
  });
  return {
    describe: vi.fn(async () => describe),
    describeGlobal: vi.fn(async () => ({
      sobjects: [
        { name: 'Task', label: 'Task', queryable: true, createable: true, layoutable: true },
        { name: 'ContactHistory', label: 'Contact History', queryable: true, createable: false },
      ],
    })),
    query,
    update,
    destroy,
  };
}

const targets = [{ objectApiName: 'Contact', ids: ['003000000000001AAA', '003000000000002AAA'] }];

describe('prepareErasure', () => {
  it('plans to overwrite the fields holding personal data, and the name through its parts', async () => {
    const [contact] = await prepareErasure(org(), new PIIDetector(), 'anonymize', targets);

    expect(contact.plan).toMatchObject({ objectApiName: 'Contact', records: 2, kept: [] });
    expect(contact.plan.fields).toEqual(
      expect.arrayContaining([
        { fieldApiName: 'Email', label: 'Email', method: 'fake' },
        { fieldApiName: 'AssistantPhone', label: 'Asst. Phone', method: 'nullify' },
        { fieldApiName: 'FirstName', label: 'First Name', method: 'fake' },
        { fieldApiName: 'LastName', label: 'Last Name', method: 'fake' },
      ]),
    );
    // A title is no one's personal data by name, type or value.
    expect(contact.plan.fields?.map((f) => f.fieldApiName)).not.toContain('Title');
  });

  it('plans to overwrite every part of an address, the town and the postal code beside the street', async () => {
    // The street went, and the town, the postal code and the coordinates said
    // where the person lives on a record said erased.
    const part = (name: string, type: string, extra: object = {}) => ({
      name,
      label: name,
      type,
      updateable: true,
      nillable: true,
      ...extra,
    });
    const describe = {
      ...contactDescribe,
      fields: [
        ...contactDescribe.fields,
        part('MailingStreet', 'textarea'),
        part('MailingCity', 'string'),
        part('MailingPostalCode', 'string'),
        part('MailingCountryCode', 'picklist'),
        part('MailingLatitude', 'double'),
        part('MailingGeocodeAccuracy', 'picklist'),
        part('Home_City__c', 'string'),
        part('City_Count__c', 'double'),
        part('Sales_Country__c', 'picklist'),
        part('Billing_Zip__c', 'string', { updateable: false, createable: false }),
      ],
    };
    const [contact] = await prepareErasure(org(describe), new PIIDetector(), 'anonymize', targets);

    const planned = new Map(contact.plan.fields?.map((f) => [f.fieldApiName, f.method]));
    expect([...planned.keys()].filter((name) => /Mailing|City|Country|Zip/.test(name))).toEqual([
      'MailingStreet',
      'MailingCity',
      'MailingPostalCode',
      'MailingCountryCode',
      'MailingLatitude',
      'Home_City__c',
    ]);
    expect(planned.get('MailingCity')).toBe('fake');
    expect(planned.get('MailingCountryCode')).toBe('nullify');
    expect(planned.get('Home_City__c')).toBe('nullify');
  });

  it('plans to overwrite a text that writes an address in a link, and says so before it runs', async () => {
    const note = {
      name: 'Note__c',
      label: 'Note',
      type: 'textarea',
      updateable: true,
      nillable: true,
    };
    const describe = { ...contactDescribe, fields: [...contactDescribe.fields, note] };
    const target = org(describe);
    const rows = found.map((row, at) => ({
      ...row,
      Note__c: at === 0 ? 'Fiche : https://crm.example/?email=jane%40example.com' : 'Rappeler',
    }));
    target.query.mockImplementation(async (soql: string) =>
      soql.startsWith('SELECT COUNT()')
        ? { totalSize: 0, records: [] }
        : { totalSize: rows.length, records: rows },
    );
    const [contact] = await prepareErasure(target, new PIIDetector(), 'anonymize', targets);

    expect(contact.plan.fields).toContainEqual({
      fieldApiName: 'Note__c',
      label: 'Note',
      method: 'nullify',
    });
  });

  it('overwrites the address a task the org archived holds, and counts the archived ones a delete takes along', async () => {
    const archived = '00T000000000001AAA';
    const query = archivingOrg({
      Task: [
        { Id: archived, Reach_Email__c: 'jane@example.com', IsArchived: true },
        { Id: '00T000000000002AAA', Reach_Email__c: null },
      ],
    });
    const taskDescribe = {
      name: 'Task',
      label: 'Task',
      queryable: true,
      updateable: true,
      deletable: true,
      fields: [
        { name: 'Id', label: 'Activity ID', type: 'id', updateable: false },
        {
          name: 'Reach_Email__c',
          label: 'Reach Email',
          type: 'email',
          updateable: true,
          nillable: true,
        },
      ],
    };
    const conn = { ...org(taskDescribe), query };

    const prepared = await prepareErasure(conn, new PIIDetector(), 'anonymize', [
      { objectApiName: 'Task', ids: [archived] },
    ]);
    await runErasure(conn, new AnonymizationEngine(), prepared);

    expect(conn.update.mock.calls[0][1]).toEqual([
      { Id: archived, Reach_Email__c: expect.not.stringContaining('jane') },
    ]);
    const [contact] = await prepareErasure({ ...org(), query }, new PIIDetector(), 'delete', [
      { objectApiName: 'Contact', ids: ['003000000000001AAA'] },
    ]);
    expect(contact.plan.related).toEqual([{ objectApiName: 'Task', label: 'Task', records: 2 }]);
  });

  it('plans a delete with what the org deletes along with it, from the objects people work with', async () => {
    const conn = org();

    const [contact] = await prepareErasure(conn, new PIIDetector(), 'delete', targets);

    expect(contact.plan).toMatchObject({
      records: 2,
      related: [{ objectApiName: 'Task', label: 'Task', records: 3 }],
      uncounted: [],
    });
    // The history the org keeps for itself is not counted, nor a lookup that does not cascade.
    const counted = conn.query.mock.calls.map(([soql]) => soql);
    expect(counted.some((soql) => soql.includes('ContactHistory'))).toBe(false);
    expect(counted.some((soql) => soql.includes('FROM Case'))).toBe(false);
  });

  it('refuses an object the connected user may not edit, and writes nothing to it', async () => {
    const conn = org({ ...contactDescribe, updateable: false });

    const prepared = await prepareErasure(conn, new PIIDetector(), 'anonymize', targets);
    await runErasure(conn, new AnonymizationEngine(undefined, 'k'), prepared);

    // What the request still has: the other way to erase, and the right to ask for.
    expect(prepared[0].plan.refused).toBe(
      'The connected user may not edit Contact records: erase them with Delete instead, or ' +
        'have an admin grant Edit on Contact in a permission set.',
    );
    expect(conn.update).not.toHaveBeenCalled();
  });

  it('refuses to overwrite an object described without a field, never said erased with every value left', async () => {
    const conn = org({ ...contactDescribe, fields: [] });

    const prepared = await prepareErasure(conn, new PIIDetector(), 'anonymize', targets);
    await runErasure(conn, new AnonymizationEngine(undefined, 'k'), prepared);

    expect(prepared[0].plan.refused).toBe(describesNoField('Contact'));
    expect(conn.update).not.toHaveBeenCalled();
  });

  it('refuses a delete the connected user may not make', async () => {
    const conn = org({ ...contactDescribe, deletable: false });

    const [contact] = await prepareErasure(conn, new PIIDetector(), 'delete', targets);

    expect(contact.plan.refused).toBe(
      'The connected user may not delete Contact records: erase them with Anonymize in place ' +
        'instead, or have an admin grant Delete on Contact in a permission set.',
    );
  });
});

describe('prepareErasure with the org classification', () => {
  /** The org's Tooling reads: Title classified GDPR on Contact, or the read refused. */
  function tooling(refusal?: Error): ToolingRead & { asked: string[] } {
    const asked: string[] = [];
    return {
      asked,
      query: async (soql: string) => {
        asked.push(soql);
        if (refusal) throw refusal;
        return {
          done: true,
          records: [
            { QualifiedApiName: 'Title', ComplianceGroup: 'GDPR' },
            {
              QualifiedApiName: 'Email',
              ComplianceGroup: 'PII;GDPR',
              SecurityClassification: 'Restricted',
            },
          ],
        };
      },
    };
  }

  it('overwrites a field the org classifies though the detector does not name it, and says its groups', async () => {
    const read = tooling();
    const conn = org();
    const prepared = await prepareErasure(conn, new PIIDetector(), 'anonymize', targets, read);
    const [contact] = prepared;

    expect(read.asked).toHaveLength(1);
    expect(contact.plan.fields).toEqual(
      expect.arrayContaining([
        {
          fieldApiName: 'Title',
          label: 'Title',
          method: 'nullify',
          orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
        },
        {
          fieldApiName: 'Email',
          label: 'Email',
          method: 'fake',
          orgClassification: {
            complianceGroups: ['PII', 'GDPR'],
            sensitivityLevel: 'Restricted',
            classification: 'PII',
          },
        },
      ]),
    );
    expect(contact.plan.classificationError).toBeUndefined();

    await runErasure(conn, new AnonymizationEngine(undefined, 'k'), prepared);
    const [, sent] = conn.update.mock.calls[0];
    expect(sent[0]).toHaveProperty('Title', null);
  });

  it('says the org refused the read, and overwrites what the detector names', async () => {
    const [contact] = await prepareErasure(
      org(),
      new PIIDetector(),
      'anonymize',
      targets,
      tooling(new Error('INSUFFICIENT_ACCESS: View Setup and Configuration is required')),
    );

    expect(contact.plan.classificationError).toMatch(/View Setup/);
    const names = contact.plan.fields?.map((f) => f.fieldApiName);
    expect(names).toContain('Email');
    expect(names).not.toContain('Title');
  });

  it('names apart a field the org classifies that the connected user cannot see, and writes nothing to it', async () => {
    const read: ToolingRead = {
      query: async () => ({
        done: true,
        records: [{ QualifiedApiName: 'Secret__c', ComplianceGroup: 'GDPR' }],
      }),
    };
    const conn = org();
    const prepared = await prepareErasure(conn, new PIIDetector(), 'anonymize', targets, read);

    expect(prepared[0].plan.hiddenClassified).toEqual([
      {
        fieldApiName: 'Secret__c',
        orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
      },
    ]);
    expect(prepared[0].plan.fields?.map((f) => f.fieldApiName)).not.toContain('Secret__c');
    await runErasure(conn, new AnonymizationEngine(undefined, 'k'), prepared);
    expect(conn.update.mock.calls[0][1][0]).not.toHaveProperty('Secret__c');
  });

  it('reads no classification for a delete', async () => {
    const read = tooling();
    await prepareErasure(org(), new PIIDetector(), 'delete', targets, read);
    expect(read.asked).toHaveLength(0);
  });
});

describe('an erasure and the fields whose API name alone says they reach or identify a person', () => {
  /** What an admin added to a contact: `required`, where the org refuses it empty. */
  const added = (name: string, type: string, required = false) => ({
    name,
    label: name.replace(/__c$/, '').replaceAll('_', ' '),
    type,
    createable: true,
    updateable: true,
    nillable: !required,
    ...(type === 'double' ? { precision: 18, scale: 0 } : { length: 80 }),
  });
  const ofThePerson = [
    added('Mobile__c', 'double'),
    added('NIR__c', 'double'),
    added('Portable__c', 'double', true),
    added('Tel__c', 'string'),
    added('SMS_Number__c', 'string', true),
    added('Courriel__c', 'string'),
  ];
  const ofThings = [
    added('Orders_Mobile__c', 'double'),
    added('Nb_Portables__c', 'double'),
    added('Order_Number__c', 'double'),
    added('Hotel__c', 'string'),
    added('Celltype__c', 'string'),
  ];
  const held = {
    Mobile__c: 33_612_345_678,
    NIR__c: 185_057_800_608_436,
    Portable__c: 33_612_345_678,
    Tel__c: 'see Mrs Martin',
    SMS_Number__c: '0612345678',
    Courriel__c: 'at home',
    Orders_Mobile__c: 12_345_678,
    Nb_Portables__c: 3,
    Order_Number__c: 45_678_901,
    Hotel__c: 'Bellevue',
    Celltype__c: 'B',
  };

  it('overwrites a mobile or a social security number held as a number, and a text named for a phone or an address', async () => {
    const conn = org({
      ...contactDescribe,
      fields: [...contactDescribe.fields, ...ofThePerson, ...ofThings],
    });
    conn.query.mockResolvedValue({
      totalSize: 2,
      records: [{ ...found[0], ...held }, found[1]],
    });

    const prepared = await prepareErasure(conn, new PIIDetector(), 'anonymize', targets);
    const planned = new Map(prepared[0].plan.fields?.map((f) => [f.fieldApiName, f.method]));
    for (const { name, nillable } of ofThePerson) {
      expect(planned.get(name), name).toBe(nillable ? 'nullify' : 'fake');
    }
    for (const { name } of ofThings) expect(planned.has(name), name).toBe(false);

    await runErasure(conn, new AnonymizationEngine(undefined, 'key'), prepared);
    const [first, second] = conn.update.mock.calls[0][1];
    expect(first).toMatchObject({ Mobile__c: null, NIR__c: null, Tel__c: null, Courriel__c: null });
    // Required: the org refuses them empty.
    expect(String(first.Portable__c)).toMatch(/^3363998\d{4}$/);
    expect(first.SMS_Number__c).toMatch(/./);
    expect(first.SMS_Number__c).not.toContain('612345678');
    for (const { name } of ofThings) expect(first).not.toHaveProperty(name);
    // Nothing held, nothing written.
    for (const { name } of ofThePerson) expect(second).not.toHaveProperty(name);
  });

  it('keeps, and says so, one the connected user may not write, and leaves a formula alone', async () => {
    const [contact] = await prepareErasure(
      org({
        ...contactDescribe,
        fields: [
          ...contactDescribe.fields,
          { ...added('Mobile__c', 'double'), createable: false, updateable: false },
          { ...added('Tel__c', 'string'), updateable: false, calculated: true },
        ],
      }),
      new PIIDetector(),
      'anonymize',
      targets,
    );
    expect(contact.plan.kept).toEqual([{ fieldApiName: 'Mobile__c', label: 'Mobile' }]);
    expect(contact.plan.fields?.map((f) => f.fieldApiName)).not.toContain('Tel__c');
  });
});

describe('an erasure and the checkboxes that say something of a person', () => {
  /** A contact with a declared disability, one an admin classified, an opt-out and a mere check. */
  const describeWithBoxes = {
    ...contactDescribe,
    fields: [
      ...contactDescribe.fields,
      ...(
        [
          ['Has_Disability__c', 'Has Disability'],
          ['Flag_9__c', 'Flag 9'],
          ['Religion_Opt_Out__c', 'Religion Opt Out'],
          ['Opposition_Demarchage__c', 'Opposition au démarchage'],
          ['Active__c', 'Active'],
        ] as const
      ).map(([name, label]) => ({
        name,
        label,
        type: 'boolean',
        updateable: true,
        nillable: false,
      })),
    ],
  };

  it('unticks those ticked, says so in its plan, and leaves the opt-out and the check as they are', async () => {
    const boxes = {
      Has_Disability__c: true,
      Flag_9__c: true,
      Religion_Opt_Out__c: true,
      Opposition_Demarchage__c: true,
      Active__c: true,
    };
    const conn = org(describeWithBoxes);
    conn.query.mockResolvedValue({
      totalSize: 2,
      records: [
        { ...found[0], ...boxes },
        { ...found[1], ...boxes, Has_Disability__c: false },
      ],
    });
    const tooling: ToolingRead = {
      query: async () => ({
        done: true,
        records: ['Flag_9__c', 'Religion_Opt_Out__c', 'Opposition_Demarchage__c'].map((name) => ({
          QualifiedApiName: name,
          ComplianceGroup: 'GDPR',
        })),
      }),
    };
    const targets = [{ objectApiName: 'Contact', ids: found.map((r) => r.Id) }];
    const prepared = await prepareErasure(conn, new PIIDetector(), 'anonymize', targets, tooling);
    const planned = new Map(prepared[0].plan.fields?.map((f) => [f.fieldApiName, f.method]));
    expect(planned.get('Has_Disability__c')).toBe('nullify');
    expect(planned.get('Flag_9__c')).toBe('nullify');
    expect(planned.has('Religion_Opt_Out__c')).toBe(false);
    expect(planned.has('Opposition_Demarchage__c')).toBe(false);
    expect(planned.has('Active__c')).toBe(false);
    // Left, and named: what the person chose, not the check made of nothing.
    expect(prepared[0].plan.optOuts?.map((f) => f.fieldApiName)).toEqual([
      'Religion_Opt_Out__c',
      'Opposition_Demarchage__c',
    ]);

    await runErasure(conn, new AnonymizationEngine(undefined, 'key'), prepared);
    const [first, second] = conn.update.mock.calls[0][1];
    expect(first).toMatchObject({ Has_Disability__c: false, Flag_9__c: false });
    // Not ticked: nothing to erase, so nothing to write.
    expect(second).not.toHaveProperty('Has_Disability__c');
    for (const row of [first, second]) {
      expect(row).not.toHaveProperty('Religion_Opt_Out__c');
      expect(row).not.toHaveProperty('Opposition_Demarchage__c');
      expect(row).not.toHaveProperty('Active__c');
    }
  });
});

describe('runErasure', () => {
  it('gives a record that is someone the name of a made-up person, as it does a contact, and no company’s', async () => {
    const field = (name: string, type = 'string', more = {}) => ({
      name,
      label: name,
      type,
      length: 80,
      createable: true,
      updateable: true,
      nillable: true,
      ...more,
    });
    const id = 'a01000000000001AAA';
    const conn = org({
      name: 'Patient__c',
      label: 'Patient',
      queryable: true,
      updateable: true,
      fields: [
        field('Id', 'id', { createable: false, updateable: false }),
        field('Name', 'string', { nameField: true }),
        field('First_Name__c'),
        field('Last_Name__c'),
      ],
    });
    conn.query.mockResolvedValue({
      totalSize: 1,
      records: [
        { Id: id, Name: 'Marie Durand', First_Name__c: 'Marie', Last_Name__c: 'Durand' } as never,
      ],
    });
    const prepared = await prepareErasure(conn, new PIIDetector(), 'anonymize', [
      { objectApiName: 'Patient__c', ids: [id] },
    ]);
    await runErasure(conn, new AnonymizationEngine(undefined, 'k'), prepared);

    const [[, [sent]]] = conn.update.mock.calls;
    // The two fields may be left empty; the Name names the record.
    expect(sent).toMatchObject({ Id: id, First_Name__c: null, Last_Name__c: null });
    const drawn = new AnonymizationEngine(undefined, 'k').anonymize(
      [{ Id: id, FirstName: 'Marie', LastName: 'Durand' }],
      ['FirstName', 'LastName'].map((fieldApiName) => ({
        objectApiName: 'Contact',
        fieldApiName,
        method: 'fake',
        config: {},
      })),
    )[0];
    expect(sent.Name).toBe(`${String(drawn?.FirstName)} ${String(drawn?.LastName)}`);
  });

  it('overwrites only the fields that held something, and sends nothing else back', async () => {
    const conn = org();
    const prepared = await prepareErasure(conn, new PIIDetector(), 'anonymize', targets);

    const [result] = await runErasure(conn, new AnonymizationEngine(undefined, 'k'), prepared);

    expect(result.counts).toMatchObject({ done: 2, failed: 0 });
    const [, sent] = conn.update.mock.calls[0];
    const [first, second] = sent;
    expect(Object.keys(first).sort()).toEqual(
      ['AssistantPhone', 'Email', 'FirstName', 'Id', 'LastName'].sort(),
    );
    expect(first.Email).not.toBe('jane@example.com');
    expect(first.AssistantPhone).toBeNull();
    expect(first.Title).toBeUndefined();
    // An empty first name stays empty: a made-up one would be data the record never had.
    expect(Object.keys(second).sort()).toEqual(['Email', 'Id', 'LastName']);
  });

  it('deletes the records found, and counts what the org refuses', async () => {
    const conn = org();
    conn.destroy.mockImplementationOnce(async (_name: string, ids: string[]) => [
      { success: true, id: ids[0] },
      { success: false, errors: [{ message: 'DELETE_FAILED: associated with cases' }] },
    ]);
    const prepared = await prepareErasure(conn, new PIIDetector(), 'delete', targets);

    const [result] = await runErasure(conn, new AnonymizationEngine(undefined, 'k'), prepared);

    expect(conn.destroy).toHaveBeenCalledWith('Contact', targets[0].ids);
    expect(result.counts).toEqual({
      done: 1,
      failed: 1,
      errors: [
        {
          objectApiName: 'Contact',
          recordId: '003000000000002AAA',
          message: 'DELETE_FAILED: associated with cases',
        },
      ],
    });
  });

  describe('of an event and its copies in the calendars of the users it invites', () => {
    const IDS = ['00U000000000001AAA', '00U000000000010AAA'];
    const text = (name: string) => ({ name, label: name, type: 'string', updateable: true });

    /** An org whose event is `Jane Doe`'s, with a copy it takes no update of and writes with the event. */
    function inviting(copyFollows = true) {
      const rows = IDS.map((Id, i) => ({ Id, IsChild: i === 1, Subject: 'Jane Doe' }));
      const conn = org({
        name: 'Event',
        label: 'Event',
        queryable: true,
        updateable: true,
        deletable: true,
        fields: [
          { name: 'Id', label: 'Event ID', type: 'id', updateable: false },
          { ...text('Subject'), nameField: true },
          { name: 'IsChild', label: 'Is Child', type: 'boolean', updateable: false },
        ],
        childRelationships: [],
      });
      conn.query.mockImplementation(async (soql: string) => {
        const records = rows.filter(({ Id }) => soql.includes(Id)).map((row) => ({ ...row }));
        return { totalSize: records.length, records: records as unknown as typeof found };
      });
      conn.update.mockImplementation(async (_name, sent) =>
        sent.map(({ Id, Subject }) => {
          const row = rows.find((one) => one.Id === Id);
          if (!row || row.IsChild) return { success: false, id: Id };
          row.Subject = String(Subject);
          if (copyFollows) rows[1].Subject = String(Subject);
          return { success: true, id: Id };
        }),
      );
      return conn;
    }

    const erase = async (conn: ReturnType<typeof inviting>, ids: string[]) => {
      const events = [{ objectApiName: 'Event', ids }];
      const prepared = await prepareErasure(conn, new PIIDetector(), 'anonymize', events);
      return runErasure(conn, new AnonymizationEngine(undefined, 'k'), prepared);
    };

    it('writes over the event alone, and counts the copy done once it reads it erased', async () => {
      const conn = inviting();

      const [{ counts }] = await erase(conn, IDS);

      expect(conn.update.mock.calls.flatMap(([, sent]) => sent.map((row) => row.Id))).toEqual([
        IDS[0],
      ]);
      expect(counts).toEqual({ done: 2, failed: 0, errors: [] });
    });

    it('says of a copy that still holds the name what erases it', async () => {
      const [{ counts }] = await erase(inviting(false), IDS);

      expect(counts).toMatchObject({ done: 1, failed: 1 });
      expect(counts.errors[0].message).toContain('Erase the event itself, or delete the copy.');
    });
  });

  it('leaves the account of a contact someone changed while its delete waited to go again', async () => {
    const [KEPT, GOING] = ['001000000000001AAA', '001000000000002AAA'];
    const [jane, john] = targets[0].ids;
    const conn = org();
    conn.describe.mockImplementation((async (name: string) =>
      name === 'Contact'
        ? {
            ...contactDescribe,
            fields: [
              ...contactDescribe.fields,
              { name: 'AccountId', label: 'Account', type: 'reference', referenceTo: ['Account'] },
            ],
          }
        : {
            ...contactDescribe,
            name: 'Account',
            childRelationships: [
              { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
            ],
          }) as never);
    const prepared = await prepareErasure(conn, new PIIDetector(), 'delete', [
      ...targets,
      { objectApiName: 'Account', ids: [KEPT, GOING] },
    ]);
    conn.query.mockImplementation(async () => ({
      totalSize: 1,
      records: [{ Id: jane, AccountId: KEPT }] as never[],
    }));
    conn.destroy.mockImplementationOnce(async () => [
      {
        success: false,
        errors: [{ statusCode: CHANGED_SINCE_SENT, message: 'it was not deleted' }],
      },
      { success: true, id: john },
    ]);

    const done = await runErasure(conn, new AnonymizationEngine(undefined, 'k'), prepared);

    expect(conn.destroy.mock.calls).toEqual([
      ['Contact', [jane, john]],
      ['Account', [GOING]],
    ]);
    expect(
      done.map(({ objectApiName, counts }) => [objectApiName, counts.done, counts.failed]),
    ).toEqual([
      ['Contact', 1, 1],
      ['Account', 1, 1],
    ]);
    expect(done[1].counts.errors).toEqual([
      {
        objectApiName: 'Account',
        message:
          'Kept: Contact records that stay hang from them, and the org deletes such records along.',
      },
    ]);
  });

  it('writes nothing once its cancel is aborted, and says what it did not do', async () => {
    const conn = org();
    const prepared = await prepareErasure(conn, new PIIDetector(), 'delete', targets);
    const cancel = new AbortController();
    cancel.abort();

    const done = await runErasure(
      conn,
      new AnonymizationEngine(undefined, 'k'),
      prepared,
      undefined,
      cancel.signal,
    );

    expect(conn.destroy).not.toHaveBeenCalled();
    expect(done).toEqual([]);
  });

  it('hears a cancel between two records it makes values up for, and writes none of them', async () => {
    const conn = org();
    const [jane] = found;
    const records = Array.from({ length: 200 }, (_, at) => ({
      ...jane,
      Id: `003${String(at + 1).padStart(12, '0')}AAA`,
    }));
    conn.query.mockResolvedValue({ totalSize: records.length, records } as never);
    const prepared = await prepareErasure(conn, new PIIDetector(), 'anonymize', [
      { objectApiName: 'Contact', ids: records.map(({ Id }) => Id) },
    ]);
    const cancel = new AbortController();
    const engine = new AnonymizationEngine(undefined, 'k');
    const { anonymize } = engine;
    let made = 0;
    vi.spyOn(engine, 'anonymize').mockImplementation((...asked) => {
      const until = performance.now() + 3;
      while (performance.now() < until);
      if (++made === 10) setImmediate(() => cancel.abort());
      return anonymize.apply(engine, asked);
    });

    const done = await runErasure(conn, engine, prepared, undefined, cancel.signal);

    expect(cancel.signal.aborted).toBe(true);
    expect(made).toBeLessThan(100);
    expect(conn.update).not.toHaveBeenCalled();
    expect(done).toEqual([]);
  });

  it('asked again once stopped, reads the records again and erases what someone typed on them in between', async () => {
    const [jane, john] = targets[0].ids;
    const held = new Map(found.map((row) => [row.Id, { ...row }]));
    const conn = org();
    conn.query.mockImplementation((async (soql: string) => {
      const records = [...held.values()].filter(({ Id }) => soql.includes(Id));
      return { totalSize: records.length, records };
    }) as never);
    const cancel = new AbortController();
    conn.update.mockImplementation(async (_name, records) => {
      for (const { Id, ...sent } of records) Object.assign(held.get(String(Id)) ?? {}, sent);
      cancel.abort();
      return records.map(({ Id }) => ({ success: true, id: Id }));
    });
    const erase = async (signal?: AbortSignal) => {
      const prepared = await prepareErasure(
        conn,
        new PIIDetector(),
        'anonymize',
        [jane, john].map((id) => ({ objectApiName: 'Contact', ids: [id] })),
      );
      return runErasure(conn, new AnonymizationEngine(undefined, 'k'), prepared, undefined, signal);
    };
    await erase(cancel.signal);
    expect(conn.update).toHaveBeenCalledTimes(1);
    expect(held.get(john)?.Email).toBe('jane.doe@example.com');

    Object.assign(held.get(jane) ?? {}, { Email: 'jane.typed@example.com' });
    const done = await erase();

    // The person asked for it gone: nothing typed since is spared, nor kept.
    expect(done.map(({ counts }) => counts.done)).toEqual([1, 1]);
    for (const { Email } of held.values()) expect(Email).not.toMatch(/^jane/);
  });
});

describe('erasureWrittenOf', () => {
  it('counts with a delete the records it deletes itself, and none of what the org deletes along with them', () => {
    // On a scratch org, a contact deleted took its task along, and neither
    // the task's before delete trigger nor its before delete flow ran: each
    // refused the task's own delete. What goes along is counted in the plan,
    // and read for no automation.
    expect(
      erasureWrittenOf([
        {
          objectApiName: 'Contact',
          label: 'Contact',
          records: 2,
          related: [
            { objectApiName: 'Task', label: 'Task', records: 3 },
            { objectApiName: 'CampaignMember', label: 'Campaign Member', records: 1 },
          ],
        },
        // Erased itself: its own delete runs what fires before it.
        {
          objectApiName: 'Task',
          label: 'Task',
          records: 1,
          related: [],
        },
        {
          objectApiName: 'Lead',
          label: 'Lead',
          records: 0,
          refused: 'The connected user may not delete Lead records.',
        },
        { objectApiName: 'Case', label: 'Case', records: 0 },
      ]),
    ).toEqual([
      { objectApiName: 'Contact', records: 2 },
      { objectApiName: 'Task', records: 1 },
    ]);
  });

  it('counts with an overwrite the records it writes over alone', () => {
    expect(
      erasureWrittenOf([
        {
          objectApiName: 'Contact',
          label: 'Contact',
          records: 2,
          fields: [{ fieldApiName: 'Email', label: 'Email', method: 'fake' }],
          kept: [],
        },
      ]),
    ).toEqual([{ objectApiName: 'Contact', records: 2 }]);
  });
});
