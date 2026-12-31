import { describe, it, expect, onTestFinished, vi } from 'vitest';
import type { ApiName, ComplianceFrameworkType, ExecutionPlan } from '@sandforge/shared';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import {
  AutopilotExecutor,
  type AutopilotExecutorDeps,
  type AutopilotRunOptions,
  type ExecutionResult,
  type InsertFn,
} from './AutopilotExecutor.js';
import { autopilotRunStatus } from './autopilotRunStatus.js';
import { ComplianceEngine } from './ComplianceEngine.js';
import { detectPersonalFields } from './personalFields.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import type { FieldDescribeResult, ObjectDescribeResult } from './SchemaScanner.js';
import { PersonaRegistry, SmartAnonymizer } from './SmartAnonymizer.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The texts of one line of a run that anonymizes every personal field. Each
 * went to the target as read: the subject "Call back Jane Doe" beside a
 * contact written under another name gave the real one back.
 */

type Row = Record<string, unknown>;

/** A fake id: the object's prefix, then a counter. */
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
const lookup = (name: string, to: string): FieldDescribeResult =>
  field(name, { type: 'reference', referenceTo: [to], length: 18 });

const FIELDS: Record<string, FieldDescribeResult[]> = {
  Account: [
    ID,
    field('Name', { nillable: false }),
    field('Site', { length: 80 }),
    field('Website', { type: 'url' }),
  ],
  Contact: [
    ID,
    field('FirstName', { length: 40 }),
    field('LastName', { length: 80, nillable: false }),
    field('Email', { type: 'email', length: 80 }),
    field('Title', { length: 128 }),
    lookup('AccountId', 'Account'),
  ],
  Case: [
    ID,
    field('Subject'),
    field('Origin', { type: 'picklist' }),
    field('Description', { type: 'textarea', length: 32000 }),
    field('Order_Number__c', { length: 20 }),
    field('Case_Label__c', { createable: false, updateable: false }),
    field('Ticket_Key__c', { externalId: true }),
    field('Badge__c', { unique: true }),
    field('Short_Note__c', { length: 24 }),
    lookup('AccountId', 'Account'),
    lookup('ContactId', 'Contact'),
  ],
};

const ROWS: Record<string, Row[]> = {
  // Written first: the contact it names is read a wave later.
  Account: [
    { Id: id('001', 1), Name: 'Orange', Site: 'c/o Jane Doe' },
    { Id: id('001', 2), Name: 'Northwind Traders', Site: 'Rose garden, door 3' },
  ],
  Contact: [
    {
      Id: id('003', 1),
      FirstName: 'Jane',
      LastName: 'Doe',
      Email: 'jane.doe@corp.example',
      Title: 'Works for Orange',
      AccountId: id('001', 1),
    },
    {
      Id: id('003', 2),
      FirstName: 'Rose',
      LastName: 'Martin',
      Email: 'rose@corp.example',
      Title: 'Orange squeezer',
      AccountId: id('001', 2),
    },
  ],
  Case: [
    {
      Id: id('500', 1),
      Subject: 'Call back DOE, Jane about Orange',
      Origin: 'Jane Doe',
      Description: 'Jane Doe called',
      Order_Number__c: '0123456789',
      Case_Label__c: 'Jane Doe',
      Ticket_Key__c: 'Jane Doe',
      Badge__c: 'Jane Doe',
      Short_Note__c: 'Jane Doe called at nine',
      AccountId: id('001', 1),
      ContactId: id('003', 1),
    },
    {
      Id: id('500', 2),
      Subject: 'Jane and Rose met John Smith, Janet Doering too',
      Origin: 'Web',
      Description: null,
      Order_Number__c: '0123456789',
      Case_Label__c: null,
      Ticket_Key__c: 'K-2',
      Badge__c: 'B-2',
      Short_Note__c: null,
      AccountId: id('001', 2),
      ContactId: null,
    },
  ],
};

/** What the source's scan describes, `without` the fields of an object its user may not see. */
function describesOf(
  without: Record<string, readonly string[]> = {},
): Map<ApiName, ObjectDescribeResult> {
  return new Map(
    Object.entries(FIELDS).map(([name, fields]) => [
      name as ApiName,
      {
        name,
        label: name,
        custom: false,
        createable: true,
        updateable: true,
        deletable: true,
        queryable: true,
        searchable: true,
        fields: fields.filter((each) => !without[name]?.includes(each.name)),
        childRelationships: [],
        recordTypeInfos: [],
      } as unknown as ObjectDescribeResult,
    ]),
  );
}

function planOf(framework: ComplianceFrameworkType, waves: readonly string[][]): ExecutionPlan {
  return {
    waves: waves.map((objects, order) => ({
      order,
      objects: objects as ApiName[],
      dependsOn: order > 0 ? [order - 1] : [],
    })),
    totalRecords: 6,
    estimatedDurationSec: 1,
    estimatedApiCalls: 3,
    complianceFramework: framework,
    anonymizationSummary: {
      totalPiiFields: 0,
      totalFieldsToAnonymize: 0,
      methodBreakdown: {
        fake: 0,
        mask: 0,
        hash: 0,
        nullify: 0,
        redact: 0,
        shuffle: 0,
        truncate: 0,
        preserve_format: 0,
        age_band: 0,
        generalize: 0,
        constant: 0,
      },
      objectsWithPii: [],
    },
    cycleResolutions: [],
  };
}

interface Asked {
  framework?: ComplianceFrameworkType;
  waves?: readonly string[][];
  rows?: Record<string, Row[]>;
  without?: Record<string, readonly string[]>;
  parentIds?: ReadonlyMap<string, readonly string[]>;
  counts?: Record<string, number>;
  /** Changes a statement's answer: refuses it, or holds its page to fewer rows. */
  answer?: (soql: string, rows: Row[]) => Row[];
  options?: AutopilotRunOptions;
  /** The target's fields, those of the source unless told. */
  target?: Record<string, FieldInfo[]>;
}

interface Ran {
  result: ExecutionResult;
  /** The rows the target was sent, by object. */
  sent: Record<string, Row[]>;
  /** The statements the source was asked besides the reads of the records. */
  statements: string[];
  /** What the source was asked and the target was sent, in order. */
  order: string[];
}

const inTarget = (fields: readonly FieldDescribeResult[]): FieldInfo[] =>
  fields.map((each) => ({
    name: each.name,
    type: each.type,
    queryable: true,
    createable: each.createable,
    isReference: each.referenceTo.length > 0,
    ...(each.length !== undefined ? { length: each.length } : {}),
    ...(each.externalId ? { externalId: true } : {}),
    ...(each.unique ? { unique: true as const } : {}),
  }));

/** Run a plan of the three objects between two fake orgs. */
async function run({
  framework = 'every_personal_field',
  waves = [['Account'], ['Contact'], ['Case']],
  rows = ROWS,
  without = {},
  parentIds = new Map(),
  counts = {},
  answer = (_soql, answered) => answered,
  options = {},
  target,
}: Asked = {}): Promise<Ran> {
  const describes = describesOf(without);
  const everything = framework === 'every_personal_field';
  const detected = detectPersonalFields(new PIIDetector(), describes, undefined, everything);
  const engine = new ComplianceEngine();
  const rules = engine.generateRules(engine.buildProfile(framework, detected));
  const sent: Record<string, Row[]> = {};
  const statements: string[] = [];
  const order: string[] = [];
  const shown = (objectApiName: string, list: Row[]): Row[] => {
    const names = new Set(describes.get(objectApiName as ApiName)?.fields.map((each) => each.name));
    return list.map((row) => Object.fromEntries(Object.entries(row).filter(([n]) => names.has(n))));
  };
  let next = 0;
  const deps: AutopilotExecutorDeps = {
    query: async (objectApiName, afterId, limit) => {
      order.push(`read ${objectApiName}`);
      const list = shown(objectApiName, rows[objectApiName] ?? []);
      return list.filter((row) => !afterId || String(row['Id']) > afterId).slice(0, limit);
    },
    queryByIds: async (objectApiName, ids) => {
      order.push(`read ${objectApiName}`);
      return shown(objectApiName, rows[objectApiName] ?? []).filter((row) =>
        ids.includes(String(row['Id'])),
      );
    },
    querySource: async (soql) => {
      statements.push(soql);
      order.push('ask the source');
      const statement = parseSoql(soql);
      return answer(
        soql,
        selectFrom(shown(statement.object, rows[statement.object] ?? []), statement),
      );
    },
    insert: vi.fn<InsertFn>(async (objectApiName, records) => {
      order.push(`write ${objectApiName}`);
      (sent[objectApiName] ??= []).push(...records.map((record) => ({ ...record })));
      return records.map(() => ({
        id: `${String(records[0]['Id']).slice(0, 3)}T${String(++next).padStart(11, '0')}AAA`,
        success: true,
        errors: [],
      }));
    }),
    anonymizer: new SmartAnonymizer(new PersonaRegistry('persona-key'), 'salt'),
    remapper: new RecordIdRemapper(),
    describeFields: async (objectApiName) =>
      target?.[objectApiName] ?? inTarget(FIELDS[objectApiName] ?? []),
  };
  const result = await new AutopilotExecutor(deps).execute(
    planOf(framework, waves),
    [],
    rules,
    new Map(
      waves
        .flat()
        .map((name) => [name, counts[name] ?? parentIds.get(name)?.length ?? rows[name].length]),
    ),
    undefined,
    parentIds,
    { sourceDescribes: describes, ...options },
  );
  return { result, sent, statements, order };
}

const sentRow = ({ sent }: Ran, objectApiName: string, at: number): Row => sent[objectApiName][at];

describe('AutopilotExecutor — the texts of one line under every_personal_field', () => {
  it('gives a contact named in a subject the name written on their own record', async () => {
    const ran = await run();

    const jane = sentRow(ran, 'Contact', 0);
    expect(jane['LastName']).not.toBe('Doe');
    expect(sentRow(ran, 'Case', 0)['Subject']).toBe(
      `Call back ${String(jane['LastName'])}, ${String(jane['FirstName'])} about ` +
        `${String(sentRow(ran, 'Account', 0)['Name'])}`,
    );
  });

  it('gives the case a contact opened the name, the address and the number written on their own record', async () => {
    const more: Record<string, FieldDescribeResult[]> = {
      Contact: [field('Phone', { type: 'phone', length: 40 })],
      Case: [
        field('SuppliedName', { length: 80 }),
        field('SuppliedEmail', { type: 'email', length: 80 }),
        field('SuppliedPhone', { length: 40 }),
      ],
    };
    const before = { ...FIELDS };
    for (const [name, fields] of Object.entries(more)) FIELDS[name] = [...FIELDS[name], ...fields];
    onTestFinished(() => void Object.assign(FIELDS, before));
    const [jane, rose] = ROWS['Contact'];
    const [first, second] = ROWS['Case'];
    const ran = await run({
      rows: {
        ...ROWS,
        Contact: [{ ...jane, Phone: '+33 1 23 45 67 81' }, rose],
        Case: [
          {
            ...first,
            SuppliedName: 'Jane Doe',
            SuppliedEmail: jane['Email'],
            SuppliedPhone: '01 23 45 67 81',
          },
          { ...second, SuppliedName: 'Robin Hale', SuppliedEmail: 'robin@corp.example' },
        ],
      },
    });

    const contact = sentRow(ran, 'Contact', 0);
    const named = [0, 1].map((at) => {
      const { FirstName, LastName } = sentRow(ran, 'Contact', at);
      return `${String(FirstName)} ${String(LastName)}`;
    });
    expect(sentRow(ran, 'Case', 0)).toMatchObject({
      SuppliedName: named[0],
      SuppliedEmail: contact['Email'],
      // The same number, as she typed it there.
      SuppliedPhone: String(contact['Phone']).replace('+33 ', '0'),
    });
    expect(named).not.toContain(sentRow(ran, 'Case', 1)['SuppliedName']);
    expect(sentRow(ran, 'Case', 1)['SuppliedName']).not.toBe('Robin Hale');
  });

  it('gives the contact of a case named by their first name alone in its subject the one written on their own record', async () => {
    const cases = ROWS['Case'].map((row, at) => ({
      ...row,
      Subject: at === 0 ? 'Call Jane, then Rose Garden' : 'Call Jane back',
    }));
    const ran = await run({ rows: { ...ROWS, Case: cases } });

    const jane = sentRow(ran, 'Contact', 0);
    expect(sentRow(ran, 'Case', 0)['Subject']).toBe(
      `Call ${String(jane['FirstName'])}, then Rose Garden`,
    );
    // A case of nobody: which Jane it is, nothing says.
    expect(sentRow(ran, 'Case', 1)['Subject']).toBe('Call Jane back');
  });

  it('gives the contact of a case named by their last name alone the one written on their own record, and anyone it copies after a title', async () => {
    const Subject = 'Doe called with Mrs Martin';
    const cases = ROWS['Case'].map((row) => ({ ...row, Subject }));
    const ran = await run({ rows: { ...ROWS, Case: cases } });

    const [doe, martin] = [0, 1].map((at) => String(sentRow(ran, 'Contact', at)['LastName']));
    expect(sentRow(ran, 'Case', 0)['Subject']).toBe(`${doe} called with Mrs ${martin}`);
    // A case of nobody: a last name without a title may be anyone's.
    expect(sentRow(ran, 'Case', 1)['Subject']).toBe(`Doe called with Mrs ${martin}`);
  });

  it('gives the address of someone in a text the one written on their own record, met before or after', async () => {
    const rows = {
      ...ROWS,
      Account: [{ ...ROWS['Account'][0], Site: 'jane.doe@corp.example' }],
      Case: [{ ...ROWS['Case'][0], ContactId: null, Subject: 'From rose@corp.example' }],
    };
    const ran = await run({ rows });

    const [jane, rose] = [0, 1].map((at) => String(sentRow(ran, 'Contact', at)['Email']));
    expect(sentRow(ran, 'Account', 0)['Site']).toBe(jane);
    expect(sentRow(ran, 'Case', 0)['Subject']).toBe(`From ${rose}`);
    for (const address of [jane, rose]) expect(address).toMatch(/^[^@\s]+@[^@\s]+\.invalid$/);
  });

  it('knows the people before the first record that may name them, whatever the order it writes in', async () => {
    const parentFirst = await run();
    const childFirst = await run({ waves: [['Case'], ['Account', 'Contact']] });

    for (const ran of [parentFirst, childFirst]) {
      const jane = sentRow(ran, 'Contact', 0);
      const named = `${String(jane['FirstName'])} ${String(jane['LastName'])}`;
      expect(sentRow(ran, 'Account', 0)['Site']).toBe(`c/o ${named}`);
      expect(String(sentRow(ran, 'Case', 0)['Subject'])).not.toMatch(/doe|jane|orange/i);
      const { order } = ran;
      expect(order.lastIndexOf('ask the source')).toBeLessThan(
        order.findIndex((each) => each.startsWith('write')),
      );
    }
  });

  it('leaves what only looks like one: a first name alone, a word that is a company, someone not copied, a number', async () => {
    const ran = await run();

    expect(sentRow(ran, 'Case', 1)['Subject']).toBe(ROWS['Case'][1]['Subject']);
    expect(sentRow(ran, 'Account', 1)['Site']).toBe('Rose garden, door 3');
    // "Orange" is a word in a record tied to another company.
    expect(sentRow(ran, 'Contact', 1)['Title']).toBe('Orange squeezer');
    expect(sentRow(ran, 'Contact', 0)['Title']).toBe(
      `Works for ${String(sentRow(ran, 'Account', 0)['Name'])}`,
    );
    expect(sentRow(ran, 'Case', 0)['Order_Number__c']).toBe('0123456789');
  });

  it('leaves a key and a picklist as read, and holds a text to the length of its field', async () => {
    const ran = await run();

    const [first] = ran.sent['Case'];
    expect(first['Ticket_Key__c']).toBe('Jane Doe');
    expect(first['Badge__c']).toBe('Jane Doe');
    expect(first['Origin']).toBe('Jane Doe');
    expect(String(first['Short_Note__c'])).not.toContain('Jane Doe');
    expect(String(first['Short_Note__c']).length).toBeLessThanOrEqual(24);
    expect(ran.result.textsCut).toEqual({ Case: { Short_Note__c: 1 } });
    // A long text is replaced whole, as before.
    expect(first['Description']).toBe('[REDACTED]');
  });

  it('names the keys it wrote as read that hold personal data, with their records, the keys of the target alone among them', async () => {
    // Of the two cases, one holds "Jane Doe" in its keys, the other a code.
    expect((await run()).result.heldInKeys).toEqual({ Case: { Badge__c: 1, Ticket_Key__c: 1 } });

    const target = {
      Case: inTarget(FIELDS['Case']).map((each) =>
        each.name === 'Subject' ? { ...each, unique: true as const } : each,
      ),
    };
    const { result } = await run({ target });
    expect(result.heldInKeys?.['Case']).toMatchObject({ Subject: 1 });
    expect(JSON.stringify(result.heldInKeys)).not.toMatch(/Doe|Jane/);
  });

  it('says nothing of keys that hold codes alone, nor under another framework', async () => {
    const rows = {
      ...ROWS,
      Case: ROWS['Case'].map((row, at) => ({ ...row, Ticket_Key__c: `K-${at}`, Badge__c: null })),
    };
    expect((await run({ rows })).result).not.toHaveProperty('heldInKeys');
    expect((await run({ framework: 'gdpr' })).result).not.toHaveProperty('heldInKeys');
  });

  it('leaves as read a text the target alone holds unique', async () => {
    const target = {
      Case: inTarget(FIELDS['Case']).map((each) =>
        each.name === 'Subject' ? { ...each, unique: true as const } : each,
      ),
    };
    const ran = await run({ target });

    expect(sentRow(ran, 'Case', 0)['Subject']).toBe('Call back DOE, Jane about Orange');
    expect(ran.result.shortTexts?.find((each) => each.objectApiName === 'Case')?.fields).toEqual([
      'Order_Number__c',
      'Short_Note__c',
    ]);
  });

  it('leaves out, and does not say it read, a text the target does not take', async () => {
    const target = {
      Case: inTarget(FIELDS['Case'])
        .filter((each) => each.name !== 'Short_Note__c')
        .map((each) => (each.name === 'Order_Number__c' ? { ...each, createable: false } : each)),
    };
    const { result } = await run({ target });

    expect(result.shortTexts?.find((each) => each.objectApiName === 'Case')?.fields).toEqual([
      'Subject',
    ]);
  });

  it('takes out of a text the address of the website it empties, and leaves another link', async () => {
    const [orange] = ROWS['Account'];
    const site = 'see www.acme.example, or www.acme-maps.example/door';
    const { sent } = await run({
      waves: [['Account']],
      rows: { Account: [{ ...orange, Website: 'https://acme.example/', Site: site }] },
    });

    expect(sent['Account'][0]['Website']).toBeNull();
    expect(sent['Account'][0]['Site']).toBe('see [REDACTED], or www.acme-maps.example/door');
  });

  it('keeps unreachable a phone or an email the target types so, a text in the source', async () => {
    const typed: Record<string, string> = { Order_Number__c: 'phone', Subject: 'email' };
    const target = {
      Case: inTarget(FIELDS['Case']).map((each) => ({
        ...each,
        type: typed[each.name] ?? each.type,
      })),
    };
    const rows = {
      ...ROWS,
      Case: ROWS['Case'].map((row) => ({ ...row, Subject: 'jo@corp.example' })),
    };
    const { sent, result } = await run({ target, rows });

    expect(sent['Case']).toHaveLength(2);
    for (const row of sent['Case']) {
      // A number no operator gives, and an address that resolves nowhere.
      expect(row['Order_Number__c']).toMatch(/^06399\d{5}$/);
      expect(row['Subject']).toMatch(/\.invalid$/);
      expect(row['Subject']).not.toContain('jo@');
    }
    expect(result.contactPoints?.fields).toEqual(
      expect.arrayContaining([
        { objectApiName: 'Case', field: 'Order_Number__c', kind: 'phone', values: 2 },
        { objectApiName: 'Case', field: 'Subject', kind: 'email', values: 2 },
      ]),
    );
  });

  it('says which texts it read and how many names it read them for, and no value', async () => {
    const { result, statements } = await run();

    expect(result.shortTexts).toEqual([
      { objectApiName: 'Account', fields: ['Site'] },
      { objectApiName: 'Contact', fields: ['Title'] },
      { objectApiName: 'Case', fields: ['Order_Number__c', 'Short_Note__c', 'Subject'] },
    ]);
    // Two for the names; then the lookups of each object at people, and the
    // relations of the accounts and the cases: every contact they name is of the run.
    expect(result.namesInTexts).toEqual({ people: 2, companies: 2, requests: statements.length });
    expect(statements.filter((soql) => / FROM Contact ORDER BY /.test(soql))).toEqual([
      'SELECT Id, FirstName, LastName FROM Contact ORDER BY Id LIMIT 2',
      // The accounts it copies are the first of theirs: not every contact's among them.
      'SELECT Id, AccountId FROM Contact ORDER BY Id LIMIT 2',
    ]);
    expect(statements.some((soql) => / FROM Contact WHERE Id IN /.test(soql))).toBe(false);
    expect(autopilotRunStatus(result)).toBe('success');
    expect(JSON.stringify([result.shortTexts, result.namesInTexts])).not.toMatch(/Doe|Orange|Rose/);
  });

  it('reads the names of the records it copies and no other, a page after the last one read', async () => {
    const people = Array.from({ length: 5 }, (_, i) => ({
      Id: id('003', i + 1),
      FirstName: `Given${i}`,
      LastName: `Family${i}`,
      Email: null,
      Title: null,
      AccountId: null,
    }));
    const cases = [{ ...ROWS['Case'][1], Subject: 'Given3 Family3 and Given4 Family4' }];
    const { statements, sent } = await run({
      waves: [['Case'], ['Contact']],
      rows: { Contact: people, Case: cases },
      counts: { Contact: 4 },
      // The org makes a page as long as it likes.
      answer: (_soql, rows) => rows.slice(0, 3),
    });

    expect(statements.filter((soql) => soql.includes('LastName'))).toEqual([
      'SELECT Id, FirstName, LastName FROM Contact ORDER BY Id LIMIT 4',
      `SELECT Id, FirstName, LastName FROM Contact WHERE Id > '${id('003', 3)}' ORDER BY Id LIMIT 1`,
    ]);
    // The fifth is past the records the run copies, and none of them points at them.
    expect(String(sent['Case'][0]['Subject'])).toMatch(/^(?!Given3)\S+ \S+ and Given4 Family4$/);
  });

  it('gives a contact its plan leaves out, whom a case points at, a made-up name in every text', async () => {
    const { result, sent, order } = await run({
      waves: [['Account'], ['Case']],
      options: {
        describeSource: async (name) => {
          if (!FIELDS[name]) throw Object.assign(new Error(name), { errorCode: 'NOT_FOUND' });
          return FIELDS[name];
        },
      },
    });
    const subject = String(sent['Case'][0]['Subject']);

    expect(subject).toMatch(/^Call back (?!DOE)[^,]+, (?!Jane)\S+ about /);
    expect(sent).not.toHaveProperty('Contact');
    // Before the first write.
    expect(order.lastIndexOf('ask the source')).toBeLessThan(order.indexOf('write Account'));
    expect(autopilotRunStatus(result)).toBe('success');
  });

  it.each<[string, readonly string[][], Record<string, number>]>([
    ['its plan leaves out', [['Contact'], ['Case']], {}],
    ['past the first it copies', [['Account'], ['Contact'], ['Case']], { Account: 1 }],
  ])(
    'gives the company of an account %s a made-up name in the texts tied to it',
    async (_, waves, counts) => {
      const rows = structuredClone(ROWS);
      rows['Contact'][1]['Title'] = 'Buyer at Northwind Traders';
      rows['Case'][1]['Subject'] = 'Northwind Traders called about Orange';
      const { result, sent, statements } = await run({
        waves,
        rows,
        counts,
        options: { describeSource: async (name) => FIELDS[name] ?? [] },
      });
      const title = String(sent['Contact'][1]['Title']);

      expect(title).toMatch(/^Buyer at (?!Northwind)\S.*$/);
      const company = title.slice('Buyer at '.length);
      expect(sent['Case'][1]['Subject']).toBe(`${company} called about Orange`);
      expect(sent['Contact'][0]['Title']).not.toContain('Orange');
      expect(
        statements.filter((soql) => / FROM Account WHERE Id IN /.test(soql)).length,
      ).toBeLessThanOrEqual(1);
      expect(autopilotRunStatus(result)).toBe('success');
    },
  );

  it('reads by id the names of the parents it reads by id', async () => {
    const { statements, sent } = await run({
      waves: [['Case'], ['Contact']],
      parentIds: new Map([['Contact', [id('003', 1)]]]),
    });

    expect(statements.filter((soql) => soql.includes('LastName'))).toEqual([
      `SELECT Id, FirstName, LastName FROM Contact WHERE (Id IN ('${id('003', 1)}')) ORDER BY Id LIMIT 1`,
    ]);
    expect(String(sent['Case'][0]['Subject'])).not.toMatch(/doe/i);
  });

  it('says it could not look for the names of an object whose read is refused, and ends partial', async () => {
    const { result, sent } = await run({
      answer: (soql, rows) => {
        if (soql.includes('FROM Contact')) {
          throw Object.assign(new Error('sObject type Contact is not supported'), {
            errorCode: 'INVALID_TYPE',
          });
        }
        return rows;
      },
    });

    expect(result.namesInTexts?.unread).toEqual([
      { objectApiName: 'Contact', code: 'INVALID_TYPE' },
    ]);
    expect(autopilotRunStatus(result)).toBe('partial');
    // Its records are written all the same.
    expect(sent['Case']).toHaveLength(2);
  });

  it('says it could not look for the names of an object whose first name the user may not see', async () => {
    const { result } = await run({ without: { Contact: ['FirstName'] } });

    expect(result.namesInTexts?.people).toBe(0);
    expect(result.namesInTexts?.unread).toEqual([
      { objectApiName: 'Contact', code: 'INVALID_FIELD' },
    ]);
    expect(autopilotRunStatus(result)).toBe('partial');
  });

  it('is refused before it writes when nothing says which fields its source has', async () => {
    const asked = run({ options: { sourceDescribes: undefined } });

    await expect(asked).rejects.toThrow(/one-line texts/);
  });
});

describe('AutopilotExecutor — the texts of one line under any other framework', () => {
  /** What gdpr writes over: the names and the address its detector finds, the texts as read. */
  const GDPR: Record<string, Row[]> = {
    ...ROWS,
    Contact: [
      {
        ...ROWS['Contact'][0],
        FirstName: 'Kit',
        LastName: 'Marshfield',
        Email: 'kit.marshfield.c57d@example.com',
      },
      {
        ...ROWS['Contact'][1],
        FirstName: 'Quinn',
        LastName: 'Oakford',
        Email: 'quinn.oakford.3252@example.com',
      },
    ],
  };

  it('leaves a last name alone in a text as read under gdpr, whoever it is about', async () => {
    const Subject = 'Mrs Doe called, Doe called again';
    const cases = ROWS['Case'].map((row) => ({ ...row, Subject }));
    const ran = await run({ framework: 'gdpr', rows: { ...ROWS, Case: cases } });

    expect(sentRow(ran, 'Contact', 0)['LastName']).not.toBe('Doe');
    expect(sentRow(ran, 'Case', 0)['Subject']).toBe(Subject);
  });

  it.each([
    ['none', ROWS],
    ['gdpr', GDPR],
  ] as const)(
    'reads and writes under %s, byte for byte, what it wrote before it read them',
    async (framework, written) => {
      // Contact points kept, and the personas drawn with a fixed key: the same rows every run.
      const { sent, result, statements, order } = await run({
        framework,
        options: { keepContactPoints: true },
      });

      expect(JSON.stringify(sent)).toBe(JSON.stringify(written));
      expect(statements).toEqual([]);
      expect(order).toEqual([
        'read Account',
        'write Account',
        'read Contact',
        'write Contact',
        'read Case',
        'write Case',
      ]);
      expect(result).not.toHaveProperty('shortTexts');
      expect(result).not.toHaveProperty('namesInTexts');
    },
  );
});

describe('AutopilotExecutor — an encrypted field its user reads masked', () => {
  const MASK = '***-**-1234';
  const locker = field('Locker__c', { type: 'encryptedstring', length: 40 });
  const rows = {
    ...ROWS,
    Contact: ROWS['Contact'].map((row, at) => ({ ...row, Locker__c: at === 0 ? MASK : null })),
  };
  /** Runs with the field on the contact, for a user who views encrypted data or not. */
  const lockers = (views: boolean, framework?: ComplianceFrameworkType): Promise<Ran> => {
    FIELDS['Contact'].push(locker);
    return run({
      rows,
      ...(framework ? { framework } : {}),
      answer: (soql, answered) =>
        soql.includes('UserPermissionAccess')
          ? [{ PermissionsViewEncryptedData: views }]
          : answered,
    }).finally(() => FIELDS['Contact'].splice(FIELDS['Contact'].indexOf(locker), 1));
  };

  it.each(['every_personal_field', 'none'] as const)(
    'goes without it rather than with its mask, and says so, under %s',
    async (framework) => {
      const ran = await lockers(false, framework);

      expect(sentRow(ran, 'Contact', 0)).not.toHaveProperty('Locker__c');
      expect(ran.result.encryptedFieldsLeftOut).toEqual([
        { objectApiName: 'Contact', fields: ['Locker__c'] },
      ]);
      const read = ran.result.shortTexts?.find((each) => each.objectApiName === 'Contact');
      expect(read?.fields ?? []).not.toContain('Locker__c');
    },
  );

  it('writes it for a user who views encrypted data', async () => {
    const ran = await lockers(true, 'none');

    expect(sentRow(ran, 'Contact', 0)['Locker__c']).toBe(MASK);
    expect(ran.result).not.toHaveProperty('encryptedFieldsLeftOut');
  });
});
