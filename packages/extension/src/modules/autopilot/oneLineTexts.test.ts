import { describe, expect, it, vi } from 'vitest';
import type { ApiName, AutopilotAnonymizationRule } from '@sandforge/shared';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import { ComplianceEngine } from './ComplianceEngine.js';
import {
  OneLineTexts,
  plannedOneLineTexts,
  type OneLineTextsRun,
  type OneLineTextsScope,
} from './oneLineTexts.js';
import { detectPersonalFields } from './personalFields.js';
import type { FieldDescribeResult, ObjectDescribeResult } from './SchemaScanner.js';
import { PersonaRegistry, SmartAnonymizer } from './SmartAnonymizer.js';

type Row = Record<string, unknown>;

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const field = (name: string, more: Partial<FieldDescribeResult> = {}): FieldDescribeResult => ({
  name,
  label: name,
  type: 'string',
  nillable: true,
  createable: true,
  updateable: true,
  unique: false,
  externalId: false,
  referenceTo: [],
  relationshipName: null,
  length: 255,
  defaultValue: null,
  ...more,
});

const ID = field('Id', { type: 'id', createable: false, updateable: false });
const NAME = [field('FirstName', { length: 40 }), field('LastName', { length: 80 })];

const FIELDS: Record<string, FieldDescribeResult[]> = {
  Account: [
    ID,
    field('Name'),
    ...NAME,
    field('IsPersonAccount', { type: 'boolean', createable: false, updateable: false }),
  ],
  Contact: [
    ID,
    ...NAME,
    field('IsPersonAccount', { type: 'boolean', createable: false, updateable: false }),
  ],
  Task: [ID, field('Subject', { type: 'combobox' }), field('Description', { type: 'textarea' })],
  Product2: [ID, field('ProductCode'), field('Barcode__c', { externalId: true })],
};

const personas = (): SmartAnonymizer =>
  new SmartAnonymizer(new PersonaRegistry('persona-key'), 'salt');

interface Scoped {
  objects: string[];
  rows: Record<string, Row[]>;
  fields?: Record<string, FieldDescribeResult[]>;
  parentIds?: ReadonlyMap<string, readonly string[]>;
  counts?: Record<string, number>;
}

/** A run of `rows` that anonymizes every personal field, over a source that answers them. */
function runOver({ objects, rows, fields = FIELDS, parentIds = new Map(), counts = {} }: Scoped) {
  const describes = new Map(
    objects.map((name) => [
      name as ApiName,
      { name, fields: fields[name] } as unknown as ObjectDescribeResult,
    ]),
  );
  const engine = new ComplianceEngine();
  const rules: AutopilotAnonymizationRule[] = engine.generateRules(
    engine.buildProfile(
      'every_personal_field',
      detectPersonalFields(new PIIDetector(), describes, undefined, true),
    ),
  );
  const query = vi.fn(async (soql: string): Promise<Row[]> => {
    const statement = parseSoql(soql);
    return selectFrom(rows[statement.object] ?? [], statement);
  });
  const run: OneLineTextsRun = {
    objects,
    describes,
    rules,
    recordCounts: new Map(objects.map((name) => [name, counts[name] ?? rows[name]?.length ?? 0])),
    parentIds,
    anonymizer: personas(),
    query,
    stopped: () => false,
  };
  /** The rows of an object as the run writes them. */
  const written = async (texts: OneLineTexts, objectApiName: string): Promise<Row[]> => {
    const page = (rows[objectApiName] ?? []).map((row) => ({ ...row }));
    const redact = await texts.take(objectApiName, page);
    run.anonymizer.anonymize(page, rules, objectApiName as ApiName);
    redact();
    return page;
  };
  return { run, query, written };
}

/** `count` contacts, each with a name of their own. */
const contacts = (count: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    Id: id('003', i + 1),
    FirstName: `Given${i + 1}`,
    LastName: `Family${i + 1}`,
    IsPersonAccount: false,
  }));

describe('OneLineTexts', () => {
  it('reads the names of 100,000 contacts in 50 requests, and gives each the name of their record', async () => {
    const people = contacts(100_000);
    const task = { Id: id('00T', 1), Subject: 'Given99999 Family99999: call', Description: null };
    const { run, query, written } = runOver({
      objects: ['Task', 'Contact'],
      rows: { Contact: people, Task: [task] },
    });
    // The rows are in the order of their ids: a page is a slice, read as the org pages them.
    query.mockImplementation(async (soql) => {
      const after = / Id > '\w{3}(\d{12})/.exec(soql)?.[1];
      const from = after === undefined ? 0 : Number(after);
      return people.slice(from, from + Number(/LIMIT (\d+)$/.exec(soql)?.[1]));
    });
    // A name per record, cheap to draw a hundred thousand times.
    run.anonymizer = {
      anonymize: (records) => {
        for (const record of records) {
          if ('LastName' in record) {
            record['FirstName'] = 'Made';
            record['LastName'] = `Up${String(record['Id']).slice(3, 15)}`;
          }
        }
        return records;
      },
    };
    const texts = new OneLineTexts(run);

    await texts.readAhead();

    expect(query).toHaveBeenCalledTimes(50);
    expect(texts.report().namesInTexts).toEqual({ people: 100_000, companies: 0, requests: 50 });
    const [subject] = await written(texts, 'Task');
    expect(subject['Subject']).toBe('Made Up000000099999: call');
  });

  it('takes a page the org could not give again from the last row given', async () => {
    vi.useFakeTimers();
    try {
      const { run, query } = runOver({ objects: ['Contact'], rows: { Contact: contacts(2_500) } });
      const answer = query.getMockImplementation()!;
      let asked = 0;
      query.mockImplementation(async (soql) => {
        if (++asked === 2) throw Object.assign(new Error('busy'), { statusCode: 503 });
        return answer(soql);
      });
      const texts = new OneLineTexts(run);

      const reading = texts.readAhead();
      await vi.runAllTimersAsync();
      await reading;

      expect(query.mock.calls.map(([soql]) => soql)).toEqual([
        'SELECT Id, FirstName, LastName, IsPersonAccount FROM Contact ORDER BY Id LIMIT 2000',
        ...Array.from(
          { length: 2 },
          () =>
            'SELECT Id, FirstName, LastName, IsPersonAccount FROM Contact ' +
            `WHERE Id > '${id('003', 2000)}' ORDER BY Id LIMIT 500`,
        ),
      ]);
      expect(texts.report().namesInTexts).toMatchObject({ people: 2_500 });
      expect(texts.report().namesInTexts).not.toHaveProperty('unread');
    } finally {
      vi.useRealTimers();
    }
  });

  it('names a person account by its own record, not by the contact the platform makes of it', async () => {
    const { run, written } = runOver({
      objects: ['Contact', 'Account', 'Task'],
      rows: {
        Contact: [{ Id: id('003', 1), FirstName: 'Jane', LastName: 'Doe', IsPersonAccount: true }],
        Account: [
          {
            Id: id('001', 1),
            Name: 'Jane Doe',
            FirstName: 'Jane',
            LastName: 'Doe',
            IsPersonAccount: true,
          },
        ],
        Task: [{ Id: id('00T', 1), Subject: 'Jane Doe rang', Description: null }],
      },
    });
    const texts = new OneLineTexts(run);
    await texts.readAhead();

    const [account] = await written(texts, 'Account');
    const [task] = await written(texts, 'Task');

    expect(task['Subject']).toBe(`${account['FirstName']} ${account['LastName']} rang`);
  });

  it('gives a text the made-up middle name of its record, as the record takes it', async () => {
    const person = {
      ...contacts(1)[0],
      FirstName: 'Jeanne',
      MiddleName: 'Odile',
      LastName: 'Martin',
      Label__c: 'Rappeler Odile Martin',
    };
    const { run, written } = runOver({
      objects: ['Contact'],
      fields: {
        Contact: [ID, ...NAME, field('MiddleName', { length: 40 }), field('Label__c')],
      },
      rows: { Contact: [person] },
    });

    const texts = new OneLineTexts(run);
    await texts.readAhead();
    const [row] = await written(texts, 'Contact');

    expect(row.MiddleName).toMatch(/^[A-Z][a-z]+$/);
    expect(row.Label__c).toBe(`Rappeler ${String(row.MiddleName)} ${String(row.LastName)}`);
  });

  it('gives a text the made-up name of someone whose first name is a verb, however it is typed', async () => {
    const { run, written } = runOver({
      objects: ['Task', 'Contact'],
      rows: {
        Contact: [
          { ...contacts(1)[0], FirstName: 'Will', LastName: 'Müller' },
          { ...contacts(2)[1], FirstName: 'Hope', LastName: 'de la Tour' },
        ],
        Task: ['will müller: call', 'seen Hope de la Tour', 'she will call back'].map(
          (Subject, at) => ({ Id: id('00T', at + 1), Subject, Description: null }),
        ),
      },
    });
    const texts = new OneLineTexts(run);
    await texts.readAhead();

    const tasks = await written(texts, 'Task');
    const [will, hope] = await written(texts, 'Contact');
    expect(tasks.map(({ Subject }) => Subject)).toEqual([
      `${will!['FirstName']} ${will!['LastName']}: call`,
      `seen ${hope!['FirstName']} ${hope!['LastName']}`,
      'she will call back',
    ]);
  });

  it('says it could not look for names when it has no read of its source', async () => {
    const { run } = runOver({ objects: ['Contact'], rows: { Contact: contacts(1) } });
    const texts = new OneLineTexts({ ...run, query: undefined });

    await texts.readAhead();

    expect(texts.report().namesInTexts).toEqual({
      people: 0,
      companies: 0,
      requests: 0,
      unread: [{ objectApiName: 'Contact', code: 'READ_REFUSED' }],
    });
  });

  it('says nothing of names when the run copies nobody', async () => {
    const { run, query, written } = runOver({
      objects: ['Product2'],
      rows: { Product2: [{ Id: id('01t', 1), ProductCode: 'EAN 3017620422003', Barcode__c: 'x' }] },
    });
    const texts = new OneLineTexts(run);
    await texts.readAhead();

    const [product] = await written(texts, 'Product2');

    expect(query).not.toHaveBeenCalled();
    expect(product['ProductCode']).toBe('EAN 3017620422003');
    expect(texts.report()).toEqual({
      shortTexts: [{ objectApiName: 'Product2', fields: ['ProductCode'] }],
    });
  });
});

describe('plannedOneLineTexts', () => {
  it('says the texts, whose names are read first and the requests that takes, reading nothing', async () => {
    const { run, query } = runOver({
      objects: ['Contact', 'Account', 'Task', 'Product2'],
      rows: {},
      counts: { Contact: 100_000, Account: 450, Task: 10, Product2: 0 },
      parentIds: new Map([['Account', Array.from({ length: 450 }, (_, i) => id('001', i + 1))]]),
    });

    expect(await plannedOneLineTexts(run)).toEqual({
      shortTexts: [{ objectApiName: 'Task', fields: ['Subject'] }],
      namesFrom: [
        { objectApiName: 'Contact', records: 100_000 },
        { objectApiName: 'Account', records: 450 },
      ],
      requests: 53,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('counts what the run sends', async () => {
    const { run, query } = runOver({
      objects: ['Contact', 'Task'],
      rows: { Contact: contacts(2_001), Task: [] },
    });
    const { requests } = await plannedOneLineTexts(run);

    await new OneLineTexts(run).readAhead();

    expect(query).toHaveBeenCalledTimes(requests);
  });

  it('says it copies more people than it keeps the names of, of one object or of several together', async () => {
    const fields = { ...FIELDS, Individual: [ID, ...NAME] };
    const planned = (counts: Record<string, number>) =>
      plannedOneLineTexts(runOver({ objects: Object.keys(counts), rows: {}, counts, fields }).run);
    const past = { most: 200_000, people: true };

    expect(await planned({ Contact: 300_000 })).toEqual({
      shortTexts: [],
      namesFrom: [{ objectApiName: 'Contact', records: 200_000 }],
      requests: 101,
      past,
    });
    expect(await planned({ Contact: 150_000, Individual: 100_000 })).toEqual({
      shortTexts: [],
      namesFrom: [
        { objectApiName: 'Contact', records: 150_000 },
        { objectApiName: 'Individual', records: 50_000 },
      ],
      requests: 75 + 26,
      past,
    });
    expect(await planned({ Contact: 150_000, Individual: 50_000 })).not.toHaveProperty('past');
  });

  it('says of the bound what the run says, in as many requests', async () => {
    const fields = { ...FIELDS, Individual: [ID, ...NAME] };
    const { run, query } = runOver({
      objects: ['Contact', 'Individual'],
      rows: {},
      counts: { Contact: 150_000, Individual: 100_000 },
      fields,
    });
    // The page past the last id read, each record under a name of its own.
    query.mockImplementation(async (soql) => {
      const [, object, after = '0', limit] =
        / FROM (\w+)(?: WHERE Id > '\w{3}(\d{12})AAA')? ORDER BY Id LIMIT (\d+)$/.exec(soql) ?? [];
      return Array.from({ length: Number(limit) }, (_, i) => ({
        Id: id(object === 'Contact' ? '003' : '0PK', Number(after) + i + 1),
        FirstName: `Given${object}`,
        LastName: `Family${Number(after) + i + 1}`,
      }));
    });
    run.anonymizer = {
      anonymize: (records) => records.map((record) => ({ ...record, LastName: 'Made' })),
    };
    const planned = await plannedOneLineTexts(run);
    const texts = new OneLineTexts(run);

    await texts.readAhead();

    expect(texts.report().namesInTexts).toEqual({
      people: 200_000,
      companies: 0,
      past: planned.past,
      requests: planned.requests,
    });
    expect(planned.past).toEqual({ most: 200_000, people: true });
  });

  it('lists the texts the target takes, and no key of its own, where its fields are given', async () => {
    const { run } = runOver({
      objects: ['Case'],
      rows: {},
      counts: { Case: 3 },
      fields: {
        Case: [ID, field('Subject'), field('Note__c'), field('Shelf__c'), field('Tag__c')],
      },
    });
    const inTarget = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
      name,
      type: 'string',
      queryable: true,
      createable: true,
      isReference: false,
      ...more,
    });
    const targetFields = async (): Promise<FieldInfo[]> => [
      inTarget('Subject', { unique: true }),
      inTarget('Note__c'),
      inTarget('Shelf__c', { createable: false }),
    ];
    const listed = async (scope: OneLineTextsScope): Promise<string[]> =>
      (await plannedOneLineTexts(scope)).shortTexts.flatMap(({ fields }) => fields);

    expect(await listed({ ...run, targetFields })).toEqual(['Note__c']);
    // A target that would not say leaves the source's list.
    expect(
      await listed({ ...run, targetFields: () => Promise.reject(new Error('no describe')) }),
    ).toEqual(['Note__c', 'Shelf__c', 'Subject', 'Tag__c']);
  });

  it('says before the run the objects whose names the user may not see', async () => {
    const { run } = runOver({
      objects: ['Contact', 'Account'],
      rows: {},
      counts: { Contact: 3, Account: 3 },
      fields: {
        Contact: FIELDS['Contact'].filter(({ name }) => name !== 'FirstName'),
        // An org of no person account: no account holds a person's name.
        Account: [ID, field('Name')],
      },
    });

    expect((await plannedOneLineTexts(run)).unread).toEqual([
      { objectApiName: 'Contact', code: 'INVALID_FIELD' },
    ]);
  });
});
