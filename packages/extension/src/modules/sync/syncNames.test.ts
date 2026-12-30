import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import type { SyncAnonymizedField } from './syncAnonymization.js';
import { SyncNames, syncNamesOf, type SyncNamesSource } from './syncNames.js';

type Row = Record<string, unknown>;

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const object = (
  objectApiName: string,
  overrides: Partial<SyncObjectConfig> = {},
): SyncObjectConfig => ({
  objectApiName,
  operation: 'upsert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...overrides,
});

const FIRST: SyncAnonymizedField = { name: 'FirstName', treatment: { generator: 'firstName' } };
const LAST: SyncAnonymizedField = { name: 'LastName', treatment: { generator: 'lastName' } };
const NAME: SyncAnonymizedField = { name: 'Name', treatment: { generator: 'companyName' } };
const SUPPLIED: SyncAnonymizedField = {
  name: 'SuppliedName',
  treatment: { generator: 'lastName' },
};

/** What the run writes for a value, told from the value itself. */
const written = (_field: SyncAnonymizedField, value: unknown): string => `<${String(value)}>`;

/** A source of pages per object, and what was asked of it. */
function sourceOf(objects: Record<string, { fields: string[]; pages: Row[][] }>) {
  const asked: string[] = [];
  const left = new Map<string, Row[][]>();
  const page = (name: string) => {
    const [records = [], ...rest] = left.get(name) ?? [];
    left.set(name, rest);
    return rest.length > 0
      ? { records, done: false, nextRecordsUrl: name }
      : { records, done: true };
  };
  const source: SyncNamesSource = {
    describe: async (name) => ({ fields: objects[name].fields.map((field) => ({ name: field })) }),
    query: async (soql) => {
      asked.push(soql);
      const name = /FROM (\w+)/.exec(soql)![1];
      left.set(name, objects[name].pages);
      return page(name);
    },
    queryMore: async (url) => page(url),
  };
  return { source, asked };
}

const person = (n: number, first: string, last: string, over: Row = {}): Row => ({
  Id: fakeId('003', n),
  FirstName: first,
  LastName: last,
  ...over,
});

/** What a text of a record that points nowhere becomes. */
const read = (names: SyncNames, text: string, record: Row = { Id: fakeId('500', 9) }): string => {
  const around = names.of(object('Case'), [], [record])(0);
  let out = text;
  for (const { start, end, replacement } of [...(around?.foundIn(text, []) ?? [])].reverse()) {
    out = out.slice(0, start) + replacement + out.slice(end);
  }
  return out;
};

describe('SyncNames', () => {
  it('follows the pages of an object, counts its requests, and leaves out the contact of a person account', async () => {
    const { source, asked } = sourceOf({
      Contact: {
        fields: ['Id', 'FirstName', 'LastName', 'IsPersonAccount'],
        pages: [
          [person(1, 'Marie', 'Dupont')],
          [person(2, 'Paul', 'Martin', { IsPersonAccount: true }), person(3, 'Anne', 'Roy')],
        ],
      },
    });
    const names = new SyncNames(written);
    // The account may come after its contact: which of the two holds the name
    // is known before any is read.
    await names.readAhead(
      [
        { config: object('Contact'), fields: async () => [FIRST, LAST] },
        { config: object('Account'), fields: async () => [] },
      ],
      source,
      () => false,
    );

    expect(asked).toEqual([
      'SELECT Id, FirstName, LastName, IsPersonAccount FROM Contact ORDER BY Id LIMIT 200001',
    ]);
    // A describe and two pages.
    expect(names.report()).toEqual({
      namesInTexts: { people: 2, companies: 0, wholeTables: true, requests: 3 },
    });
  });

  it('reads the name of a person account from its contact where the run copies no account', async () => {
    const { source } = sourceOf({
      Contact: {
        fields: ['Id', 'FirstName', 'LastName', 'IsPersonAccount'],
        pages: [
          [person(1, 'Marie', 'Dupont'), person(2, 'Paul', 'Martin', { IsPersonAccount: true })],
        ],
      },
    });
    const names = new SyncNames(written);
    await names.readAhead(
      [{ config: object('Contact'), fields: async () => [FIRST, LAST] }],
      source,
      () => false,
    );

    expect(names.report().namesInTexts).toMatchObject({ people: 2 });
  });

  it('keeps no more names than its bound, asks for one more, and says it met it', async () => {
    const { source, asked } = sourceOf({
      Contact: {
        fields: ['Id', 'FirstName', 'LastName'],
        pages: [
          [person(1, 'Marie', 'Dupont'), person(2, 'Paul', 'Martin'), person(3, 'Al', 'Roy')],
        ],
      },
    });
    const names = new SyncNames(written, 2);
    await names.readAhead(
      [{ config: object('Contact'), fields: async () => [FIRST, LAST] }],
      source,
      () => false,
    );

    expect(asked[0]).toMatch(/LIMIT 3$/);
    expect(names.report().namesInTexts).toMatchObject({
      people: 2,
      past: { most: 2, people: true },
    });
  });

  it('finds a full name of which one field is the key the write matches on, written as read', async () => {
    const { source, asked } = sourceOf({
      Contact: {
        fields: ['Id', 'FirstName', 'LastName'],
        pages: [[person(1, 'Marie', 'Dupont')]],
      },
    });
    const names = new SyncNames(written);
    await names.readAhead(
      [{ config: object('Contact'), fields: async () => [FIRST] }],
      source,
      () => false,
    );

    expect(asked).toEqual(['SELECT Id, FirstName, LastName FROM Contact ORDER BY Id LIMIT 200001']);
    expect(read(names, 'DUPONT Marie called')).toBe('Dupont <Marie> called');
  });

  it('reads no name of an object that holds none, nor of one whose fields are written as read', async () => {
    const { source, asked } = sourceOf({
      Contact: { fields: ['Id', 'FirstName', 'LastName'], pages: [] },
      Lead: { fields: ['Id', 'Company'], pages: [] },
    });
    const names = new SyncNames(written);
    await names.readAhead(
      [
        // Both its names are written as read.
        { config: object('Contact'), fields: async () => [] },
        // A lead's company is its own row's.
        {
          config: object('Lead'),
          fields: async () => [{ ...NAME, name: 'Company' }],
        },
      ],
      source,
      () => false,
    );

    expect(asked).toEqual([]);
    expect(names.report()).toEqual({});
  });

  it('reads the names a mapping or a different case takes to the target, and those of a field left out of the write', async () => {
    const { source, asked } = sourceOf({
      Contact: {
        fields: ['Id', 'Prenom__c', 'LastName'],
        pages: [[{ Id: fakeId('003', 1), Prenom__c: 'Marie', LastName: 'Dupont' }]],
      },
    });
    const names = new SyncNames(written);
    const config = object('Contact', {
      fieldMappings: [{ sourceField: 'prenom__c', targetField: 'FirstName', type: 'rename' }],
      excludedFields: ['LastName'],
    });
    await names.readAhead([{ config, fields: async () => [FIRST, LAST] }], source, () => false);

    expect(asked).toEqual(['SELECT Id, Prenom__c, LastName FROM Contact ORDER BY Id LIMIT 200001']);
    expect(read(names, 'Call Marie Dupont.')).toBe('Call <Marie> <Dupont>.');
  });

  /** What a run says of the names of an object of which the source shows `fields`, and holds `rows`. */
  const saidOf = async (
    config: SyncObjectConfig,
    fields: string[],
    rows: Row[],
    chosen: SyncAnonymizedField[],
    hiddenInTarget: string[] = [],
  ) => {
    const { source, asked } = sourceOf({ [config.objectApiName]: { fields, pages: [rows] } });
    const names = new SyncNames(written);
    await names.readAhead(
      [{ config, fields: async () => chosen, hiddenNames: async () => hiddenInTarget }],
      source,
      () => false,
    );
    return { unread: names.report().namesInTexts?.unread, missing: names.missing, asked };
  };
  const HIDDEN = (objectApiName: string) => [
    expect.objectContaining({ objectApiName, code: 'INVALID_FIELD' }),
  ];

  it('says whose first or last name the source hides from its user, whichever of the two', async () => {
    for (const shown of [['LastName'], ['FirstName'], ['Name']]) {
      const { unread, missing, asked } = await saidOf(
        object('Contact', { where: "LeadSource = 'Web'" }),
        ['Id', ...shown],
        [person(1, 'Marie', 'Dupont')],
        [FIRST, LAST],
      );

      expect(unread).toEqual(HIDDEN('Contact'));
      expect(missing).toBe(true);
      // One record, under the object's own filter: the run has someone to name.
      expect(asked).toEqual([
        "SELECT Id FROM Contact WHERE (LeadSource = 'Web') ORDER BY Id LIMIT 1",
      ]);
    }
  });

  it('says it where the two orgs hide both names, and no field of the object holds one', async () => {
    const rows = [person(1, 'Marie', 'Dupont')];
    const both = ['FirstName', 'LastName'];

    expect((await saidOf(object('Contact'), ['Id'], rows, [], both)).unread).toEqual(
      HIDDEN('Contact'),
    );
    // Written as read, as the key the write matches on: the target shows them.
    expect((await saidOf(object('Contact'), ['Id'], rows, [], [])).unread).toBeUndefined();
  });

  it('says nothing of a hidden name where the run reads nobody, nor of a company', async () => {
    const accounts = ['Id', 'Name', 'IsPersonAccount', 'LastName'];
    const acme = { Id: fakeId('001', 1), Name: 'Acme', IsPersonAccount: false };

    expect((await saidOf(object('Contact'), ['Id'], [], [FIRST, LAST])).unread).toBeUndefined();
    // A source without person accounts, whatever the target has.
    expect(
      (await saidOf(object('Account'), ['Id', 'Name'], [acme], [NAME, FIRST, LAST])).unread,
    ).toBeUndefined();
    const { asked } = await saidOf(object('Account'), accounts, [acme], [NAME, FIRST, LAST]);
    expect(asked[0]).toBe(
      'SELECT Id FROM Account WHERE (IsPersonAccount = true) ORDER BY Id LIMIT 1',
    );
  });

  it('takes for shown a first name the run reads in another field', async () => {
    const config = object('Contact', {
      fieldMappings: [{ sourceField: 'Prenom__c', targetField: 'FirstName', type: 'rename' }],
    });
    const { unread } = await saidOf(
      config,
      ['Id', 'Prenom__c', 'LastName'],
      [{ Id: fakeId('003', 1), Prenom__c: 'Marie', LastName: 'Dupont' }],
      [FIRST, LAST],
    );

    expect(unread).toBeUndefined();
  });

  it('reads with a name the fields a formula makes it of, and leaves out one the source does not show', async () => {
    const { source, asked } = sourceOf({
      Contact: {
        fields: ['Id', 'FirstName', 'LastName', 'Salutation'],
        pages: [[person(1, 'Marie', 'Dupont', { Salutation: 'Ms.' })]],
      },
    });
    const names = new SyncNames(written);
    const config = object('Contact', {
      fieldMappings: [
        { sourceField: '{Salutation} {Rank__c}', targetField: 'firstname', type: 'formula' },
      ],
    });
    await names.readAhead([{ config, fields: async () => [FIRST, LAST] }], source, () => false);

    expect(asked).toEqual([
      'SELECT Id, FirstName, LastName, Salutation FROM Contact ORDER BY Id LIMIT 200001',
    ]);
    expect(read(names, 'Marie Dupont called')).toBe('<Ms. > <Dupont> called');
  });

  it('looks for the names a constant writes over, whichever field holds them, and keeps the pair the others make', async () => {
    const { source } = sourceOf({
      Guest__c: {
        fields: ['Id', 'First_Name__c', 'Last_Name__c', 'Prenom__c', 'AssistantName'],
        pages: [
          [
            {
              Id: fakeId('a01', 1),
              First_Name__c: 'Marie',
              Last_Name__c: 'Dupont',
              Prenom__c: 'Paul',
              AssistantName: 'Anne Roy',
            },
          ],
        ],
      },
    });
    const constant = (targetField: string) => ({
      sourceField: 'Test',
      targetField,
      type: 'constant' as const,
    });
    const names = new SyncNames(written);
    await names.readAhead(
      [
        {
          config: object('Guest__c', {
            fieldMappings: [constant('Prenom__c'), constant('AssistantName')],
          }),
          fields: async () => [
            { ...FIRST, name: 'First_Name__c' },
            { ...LAST, name: 'Last_Name__c' },
          ],
        },
      ],
      source,
      () => false,
    );

    expect(read(names, 'Marie Dupont and Anne Roy')).toBe('<Marie> <Dupont> and Test');
  });

  it('looks for a first name alone in the texts of the records that point at its person', () => {
    const names = new SyncNames(written);
    names.of(object('Contact'), [FIRST, LAST], [person(1, 'Marie', 'Dupont')]);

    const task = { Id: fakeId('00T', 1), WhoId: fakeId('003', 1) };
    expect(read(names, 'Rappeler Marie demain', task)).toBe('Rappeler <Marie> demain');
    expect(read(names, 'Rappeler Marie demain')).toBe('Rappeler Marie demain');
  });

  it('looks for a last name alone in the texts of the records that point at its person, and after a title in any', () => {
    const names = new SyncNames(written);
    names.of(object('Contact'), [FIRST, LAST], [person(1, 'Marie', 'Dupont')]);

    const task = { Id: fakeId('00T', 1), WhoId: fakeId('003', 1) };
    expect(read(names, 'Dupont rappelle demain', task)).toBe('<Dupont> rappelle demain');
    expect(read(names, 'Dupont rappelle demain')).toBe('Dupont rappelle demain');
    expect(read(names, 'Mme Dupont rappelle demain')).toBe('Mme <Dupont> rappelle demain');
  });

  it('looks for the last name of someone who holds no first name', () => {
    const names = new SyncNames(written);
    names.of(object('Contact'), [FIRST, LAST], [person(1, '', 'Dupont', { FirstName: null })]);

    const task = { Id: fakeId('00T', 1), WhoId: fakeId('003', 1) };
    expect(read(names, 'Dupont called', task)).toBe('<Dupont> called');
    expect(read(names, 'Dupont called')).toBe('Dupont called');
  });

  it('looks for someone whose first name is a verb in any text, however they are typed', () => {
    const names = new SyncNames(written);
    names.of(
      object('Contact'),
      [FIRST, LAST],
      [person(1, 'Will', 'Müller'), person(2, 'Hope', 'de la Tour')],
    );

    expect(read(names, 'will müller called, she will call back')).toBe(
      '<Will> <Müller> called, she will call back',
    );
    expect(read(names, 'Hope de la Tour: refund')).toBe('<Hope> <de la Tour>: refund');
    expect(read(names, 'DE LA TOUR, hope')).toBe('<de la Tour>, <Hope>');
  });

  it('reads ahead the first name a person prefers with their own, and finds them by either', async () => {
    const { source, asked } = sourceOf({
      Contact: {
        fields: ['Id', 'FirstName', 'LastName', 'Preferred_First_Name__c'],
        pages: [[person(1, 'Marie', 'Dupont', { Preferred_First_Name__c: 'Manon' })]],
      },
    });
    const names = new SyncNames(written);
    const preferred: SyncAnonymizedField = {
      name: 'Preferred_First_Name__c',
      treatment: { generator: 'firstName' },
    };
    await names.readAhead(
      [{ config: object('Contact'), fields: async () => [FIRST, LAST, preferred] }],
      source,
      () => false,
    );

    expect(asked).toEqual([
      'SELECT Id, FirstName, LastName, Preferred_First_Name__c FROM Contact ORDER BY Id LIMIT 200001',
    ]);
    expect(read(names, 'Manon Dupont called')).toBe('<Manon> <Dupont> called');
    expect(read(names, 'Marie Dupont called')).toBe('<Marie> <Dupont> called');
    expect(names.report()).toMatchObject({ namesInTexts: { people: 1 } });
  });

  it('reads ahead the Name of an object whose own fields say its records are people, made of what they hold', async () => {
    const { source, asked } = sourceOf({
      Patient__c: {
        fields: ['Id', 'Name', 'First_Name__c', 'DOB__c'],
        pages: [[{ Id: fakeId('a01', 1), Name: 'Marie Durand', First_Name__c: 'Marie' }]],
      },
    });
    const whole: SyncAnonymizedField = {
      name: 'Name',
      treatment: { generator: 'fullName' },
      halves: { first: 'First_Name__c' },
    };
    const held: unknown[] = [];
    const names = new SyncNames((field, value, valueOf) => {
      held.push(valueOf?.('First_Name__c'));
      return written(field, value);
    });
    await names.readAhead(
      [{ config: object('Patient__c'), fields: async () => [whole] }],
      source,
      () => false,
    );

    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^SELECT Id, Name.* FROM Patient__c ORDER BY Id /);
    expect(read(names, 'Marie Durand called')).toBe('<Marie Durand> called');
    expect(held).toContain('Marie');
    expect(names.report()).toMatchObject({ namesInTexts: { people: 1 } });
  });

  it('takes the name a case was opened under as its record is read, for the texts after it', () => {
    const names = new SyncNames(written);
    const opened = fakeId('500', 1);
    names.of(object('Case'), [SUPPLIED], [{ Id: opened, SuppliedName: 'Marie Dupont' }]);

    const text = 'Marie Dupont wrote again';
    expect(read(names, text, { Id: fakeId('00a', 1), ParentId: opened })).toBe(
      '<Marie Dupont> wrote again',
    );
    // In a text about another case, the name is anyone's.
    expect(read(names, text)).toBe(text);
    // Nothing was read ahead: no request is said.
    expect(names.report()).toEqual({
      namesInTexts: { people: 1, companies: 0, sendersApart: 1 },
    });
  });

  it('reads ahead whoever wrote in, with the address that says the name is theirs, and those who signed alone', async () => {
    const fields = ['Id', 'SuppliedName', 'SuppliedEmail', 'ParentId'];
    const { source, asked } = sourceOf({
      Case: {
        fields,
        pages: [
          [
            {
              Id: fakeId('500', 1),
              SuppliedName: 'Marie Dupont',
              SuppliedEmail: 'marie.dupont@mail.example',
            },
            {
              Id: fakeId('500', 2),
              SuppliedName: 'Help Desk',
              SuppliedEmail: 'help.desk@mail.example',
            },
          ],
        ],
      },
    });
    const cases = (where?: string) => [
      { config: object('Case', { ...(where ? { where } : {}) }), fields: async () => [SUPPLIED] },
    ];
    const names = new SyncNames(written);
    await names.readAhead(cases(), source, () => false);

    expect(asked).toEqual([
      'SELECT Id, SuppliedName, SuppliedEmail, ParentId FROM Case ORDER BY Id LIMIT 200001',
    ]);
    expect(read(names, 'Marie Dupont asked the Help Desk')).toBe(
      '<Marie Dupont> asked the Help Desk',
    );
    // The third asks what a contact is named by, whom the roles of a case may point at.
    expect(names.report()).toEqual({
      namesInTexts: { people: 2, companies: 0, wholeTables: true, sendersApart: 1, requests: 3 },
    });

    // Where the source lets a statement filter on the name, no row without one.
    const filtering: SyncNamesSource = {
      ...source,
      describe: async () => ({
        fields: fields.map((name) => ({ name, filterable: name === 'SuppliedName' })),
      }),
    };
    asked.length = 0;
    const kept = new SyncNames(written);
    await kept.readAhead(cases("Origin = 'Web'"), filtering, () => false);
    expect(asked[0]).toContain(
      "FROM Case WHERE ((Origin = 'Web') AND SuppliedName != null) ORDER BY Id",
    );
    // Those its own filter keeps are the records the run copies.
    expect(kept.report().namesInTexts).not.toHaveProperty('wholeTables');
  });

  it('gives a text the company its record points at, and that of a record it points at', async () => {
    const { source } = sourceOf({
      Account: {
        fields: ['Id', 'Name'],
        pages: [[{ Id: fakeId('001', 1), Name: 'Orange Bleue' }]],
      },
    });
    const names = new SyncNames(written);
    await names.readAhead(
      [{ config: object('Account'), fields: async () => [NAME] }],
      source,
      () => false,
    );
    const companiesOf = (record: Row): string[] =>
      (names.of(object('Case'), [], [record])(0)?.companies ?? []).map(({ original }) => original);

    expect(companiesOf({ Id: fakeId('500', 1), AccountId: fakeId('001', 1) })).toEqual([
      'Orange Bleue',
    ]);
    expect(companiesOf({ Id: fakeId('00a', 1), ParentId: fakeId('500', 1) })).toEqual([
      'Orange Bleue',
    ]);
    expect(companiesOf({ Id: fakeId('500', 2) })).toEqual([]);
  });

  it('stops at a cancel, and says a describe refused by its code, never by its message', async () => {
    const { source, asked } = sourceOf({
      Contact: { fields: ['Id', 'FirstName', 'LastName'], pages: [] },
    });
    const objects = [{ config: object('Contact'), fields: async () => [FIRST, LAST] }];
    await new SyncNames(written).readAhead(objects, source, () => true);
    expect(asked).toEqual([]);

    const names = new SyncNames(written);
    const describe = vi.fn(async () => {
      throw Object.assign(new Error('Marie Dupont'), { errorCode: 'INSUFFICIENT_ACCESS' });
    });
    await names.readAhead(objects, { ...source, describe }, () => false);
    expect(names.report()).toEqual({
      namesInTexts: {
        people: 0,
        companies: 0,
        unread: [{ objectApiName: 'Contact', code: 'INSUFFICIENT_ACCESS' }],
        requests: 1,
      },
    });
  });
});

describe('syncNamesOf', () => {
  it('reads through the connection it is given', async () => {
    const conn = {
      describe: vi.fn(async () => ({ fields: [{ name: 'Id' }] })),
      query: vi.fn(async () => ({ records: [], done: false, nextRecordsUrl: '/next' })),
      queryMore: vi.fn(async () => ({ records: [], done: true })),
    };
    const source = syncNamesOf(conn);
    await source.describe('Contact');
    await source.query('SELECT Id FROM Contact');
    await source.queryMore('/next');

    expect(conn.describe).toHaveBeenCalledWith('Contact');
    expect(conn.query).toHaveBeenCalledWith('SELECT Id FROM Contact');
    expect(conn.queryMore).toHaveBeenCalledWith('/next');
  });
});
