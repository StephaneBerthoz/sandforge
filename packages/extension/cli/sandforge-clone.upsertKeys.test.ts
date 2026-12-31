import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Connection, DescribeSObjectResult } from 'jsforce';
import { noFieldClassified } from '../src/test/noFieldClassified.js';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import {
  COMPUTED_NUMBERS,
  isFictional,
  LOOK_ALIKES,
  numberField,
  PERSONAL_NUMBERS,
  PHONE_NUMBERS,
  rowOf,
} from '../src/test/numberFields.js';
import { adaptDescribe, fieldInfosOf, main } from './sandforge-clone';

/*
 * A clone that anonymizes and upserts wrote every personal External ID as
 * read, the key or not, and named it so before the run whatever key the rows
 * went by. The command says before the run which it may write as read, names
 * in --json the ones it did (`keysAsRead`), and leaves them out of the fields
 * it says it anonymized, which --verify --values compares.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const CONTACT = '003000000000001AAA';
const SSN = '123-45-6789';

type Field = Record<string, unknown> & { name: string };

/** An object as a fake org describes it, every field createable and text unless told. */
function describedAs(
  name: string,
  keyPrefix: string,
  fields: Field[],
  childRelationships: Array<Record<string, unknown>> = [],
): DescribeSObjectResult {
  return {
    name,
    keyPrefix,
    createable: true,
    recordTypeInfos: [],
    childRelationships,
    fields: [{ name: 'Id', type: 'id', createable: false, nillable: false }, ...fields]
      .map((f) => ({ type: 'string', createable: true, nillable: true, ...f }))
      .map((f) => ({ referenceTo: [], relationshipName: null, cascadeDelete: false, ...f })),
  } as unknown as DescribeSObjectResult;
}

/** Contact as a fake org describes it. */
const contact = (fields: Field[]): DescribeSObjectResult => describedAs('Contact', '003', fields);

/** The contact's social security number, an External ID the org holds unique. */
const SSN_FIELD: Field = { name: 'Customer_SSN__c', length: 11, externalId: true, unique: true };

/** A sandbox of `describes` holding `rows`, running nothing; what it is sent to upsert or create is kept. */
function fakeOrg(
  describes: Record<string, DescribeSObjectResult>,
  rows: Record<string, FakeRow[]>,
) {
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const upserted: Array<{ field: string; records: Array<Record<string, unknown>> }> = [];
  const created: Array<Record<string, unknown>> = [];
  const conn = {
    sobject: (name: string) => ({
      describe: async () => {
        if (!describes[name]) throw new Error(`INVALID_TYPE: ${name}`);
        return describes[name];
      },
      create: async (records: Array<Record<string, unknown>>) =>
        records.map((record, i) => {
          created.push({ ...record });
          return {
            id: `${describes[name]?.keyPrefix}00000000090${i}AAA`,
            success: true,
            errors: [],
          };
        }),
      upsert: async (records: Array<Record<string, unknown>>, field: string) => {
        // As jsforce does: a falsy key is taken for none, and the call never leaves.
        if (records.some((record) => !record[field])) {
          throw new Error('External ID is not found in record.');
        }
        upserted.push({ field, records: records.map((r) => ({ ...r })) });
        return records.map((_, i) => ({
          id: `${describes[name]?.keyPrefix}00000000080${i}AAA`,
          success: true,
          created: true,
          errors: [],
        }));
      },
    }),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    describeGlobal: async () => ({
      sobjects: Object.values(describes).map(({ name, keyPrefix }) => ({ name, keyPrefix })),
    }),
    query: async (soql: string) => {
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (
        / FROM (FlowDefinitionView|DuplicateRule|UserSetupEntityAccess|RecordType) /.test(soql) ||
        soql.includes(" ProcessType = 'Workflow'")
      ) {
        return page([]);
      }
      const counted = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
      if (counted) return { totalSize: (rows[counted[1]] ?? []).length, done: true, records: [] };
      if (
        / WHERE CreatedById = | WHERE Id IN .*CreatedDate|CreatedDate.* WHERE Id IN /.test(soql)
      ) {
        return page([]);
      }
      return page(selectRows(rows, soql));
    },
    queryMore: async () => page([]),
    tooling: {
      query: async (soql: string) => noFieldClassified(soql),
      queryMore: async () => page([]),
    },
    request: async () => ({}),
    metadata: { read: async () => [] },
  };
  return { conn: conn as unknown as Connection, upserted, created };
}

describe('sandforge-clone, the keys --upsert matches by', () => {
  let printed: string[];
  let stdout: string;
  let orgs: Record<'SRC' | 'TGT', ReturnType<typeof fakeOrg>>;

  /** Both orgs with the contact's `fields`, the source's row holding `row`. */
  function withOrgs(fields: Field[], row: FakeRow): void {
    const describes = { Contact: contact(fields) };
    signInTo(
      fakeOrg(describes, { Contact: [{ Id: CONTACT, ...row }] }),
      fakeOrg(describes, { Contact: [{ Id: '003000000000009AAA' }] }),
    );
  }

  /** SRC and TGT, the orgs the command signs in to. */
  function signInTo(SRC: ReturnType<typeof fakeOrg>, TGT: ReturnType<typeof fakeOrg>): void {
    orgs = { SRC, TGT };
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as 'SRC' | 'TGT'].conn);
  }

  /** Run the command on the contact; the exit code it stopped on, if it stopped on one. */
  const run = (...extra: string[]): Promise<number | undefined> =>
    clone(CONTACT, '--anonymize', ...extra);

  /** Run the command on `record`; the exit code it stopped on, if it stopped on one. */
  async function clone(record: string, ...extra: string[]): Promise<number | undefined> {
    try {
      await main([
        'node',
        'sandforge-clone.ts',
        '--record',
        record,
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--skip-preflight',
        '--upsert',
        ...extra,
      ]);
      return undefined;
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
  }

  beforeEach(() => {
    printed = [];
    stdout = '';
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      printed.push(String(chunk));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('tells discovery which fields are External IDs and unique', () => {
    const fields = adaptDescribe(
      contact([SSN_FIELD, { name: 'LastName' }]) as DescribeSObjectResult,
    ).fields;
    expect(fields.find((f) => f.name === 'Customer_SSN__c')).toMatchObject({
      externalId: true,
      unique: true,
    });
    expect(fields.find((f) => f.name === 'LastName')).not.toHaveProperty('externalId');
    expect(fields.find((f) => f.name === 'LastName')).not.toHaveProperty('unique');
  });

  it('tells discovery and the run which compound a field is a part of, by which the mode everything reads an address', () => {
    const described = contact([
      { name: 'OtherCity', compoundFieldName: 'OtherAddress' },
      { name: 'LastName' },
    ]) as DescribeSObjectResult;
    for (const fields of [adaptDescribe(described).fields, fieldInfosOf(described)]) {
      expect(fields.find((f) => f.name === 'OtherCity')).toMatchObject({
        compoundFieldName: 'OtherAddress',
      });
      expect(fields.find((f) => f.name === 'LastName')).not.toHaveProperty('compoundFieldName');
    }
  });

  it('says before the run which it may write as read, upserts by it, and names it apart from what it anonymized', async () => {
    withOrgs([SSN_FIELD, { name: 'LastName' }], { LastName: 'Doe', Customer_SSN__c: SSN });

    expect(await run('--json')).toBeUndefined();

    expect(printed.join('\n')).toContain(
      'anonymize: Contact.Customer_SSN__c: personal, written as read on every row --upsert ' +
        'sends by it, those TGT does not hold yet among them — when no External ID that is not ' +
        'personal keys them —, anonymized on the rest',
    );
    expect(orgs.TGT.upserted).toHaveLength(1);
    expect(orgs.TGT.upserted[0]?.field).toBe('Customer_SSN__c');
    expect(orgs.TGT.upserted[0]?.records[0]?.['Customer_SSN__c']).toBe(SSN);
    expect(orgs.TGT.upserted[0]?.records[0]?.['LastName']).not.toBe('Doe');
    const document = JSON.parse(stdout) as {
      keysAsRead?: Record<string, string[]>;
      anonymizedFields?: Record<string, string[]>;
    };
    expect(document.keysAsRead).toEqual({ Contact: ['Customer_SSN__c'] });
    expect(document.anonymizedFields?.Contact).toContain('LastName');
    expect(document.anonymizedFields?.Contact).not.toContain('Customer_SSN__c');
  });

  it('names in its summary the personal key it wrote as read', async () => {
    withOrgs([SSN_FIELD, { name: 'LastName' }], { LastName: 'Doe', Customer_SSN__c: SSN });

    expect(await run()).toBeUndefined();

    expect(printed).toContain(
      "written as read: Contact.Customer_SSN__c (personal: the key the upsert matched the target's records by)",
    );
  });

  it('upserts by an External ID that is not personal and anonymizes the personal one, naming none as read', async () => {
    withOrgs([SSN_FIELD, { name: 'Legacy_Id__c', externalId: true, unique: true }], {
      Customer_SSN__c: SSN,
      Legacy_Id__c: 'L-1',
    });

    expect(await run('--json')).toBeUndefined();

    expect(orgs.TGT.upserted[0]?.field).toBe('Legacy_Id__c');
    expect(orgs.TGT.upserted[0]?.records[0]?.['Customer_SSN__c']).not.toBe(SSN);
    const document = JSON.parse(stdout) as {
      keysAsRead?: unknown;
      anonymizedFields?: Record<string, string[]>;
    };
    expect(document).not.toHaveProperty('keysAsRead');
    expect(document.anonymizedFields?.Contact).toContain('Customer_SSN__c');
    expect(printed.some((line) => line.startsWith('written as read:'))).toBe(false);
  });

  it('names an External ID that holds the name of the record, which the mode everything writes as read and no rule calls personal', async () => {
    const fields = [
      { name: 'Legacy_Id__c', length: 80, externalId: true, unique: true },
      { name: 'LastName' },
    ];
    withOrgs(fields, { LastName: 'Quenneville', Legacy_Id__c: 'CRM-Quenneville-0042' });

    expect(await run('--anonymize-everything', '--json')).toBeUndefined();

    // The upsert finds the record by it, run after run: the value stays.
    expect(orgs.TGT.upserted[0]?.field).toBe('Legacy_Id__c');
    expect(orgs.TGT.upserted[0]?.records[0]?.['Legacy_Id__c']).toBe('CRM-Quenneville-0042');
    const document = JSON.parse(stdout) as {
      keysAsRead?: Record<string, string[]>;
      result?: { heldInKeys?: Record<string, Record<string, number>> };
    };
    expect(document.keysAsRead).toEqual({ Contact: ['Legacy_Id__c'] });
    expect(document.result?.heldInKeys).toEqual({ Contact: { Legacy_Id__c: 1 } });
    expect(stdout).not.toContain('Quenneville');

    printed.length = 0;
    expect(await run('--anonymize-everything')).toBeUndefined();
    expect(printed.join('\n')).toContain(
      'written as read though personal data was found in it: Contact.Legacy_Id__c (1 record(s)): ' +
        'an External ID, or a field an org holds unique, is a key a write finds records by; one ' +
        'the source org classifies as personal (Setup, Compliance Categorization) is anonymized, ' +
        'and --exclude Object.Field leaves one out of the copy',
    );
  });

  it('names the texts it cut to the length of their field once an address of them was made longer, in its summary and under --json', async () => {
    withOrgs([{ name: 'LastName' }, { name: 'Desk__c', length: 40 }], {
      LastName: 'Quenneville',
      Desk__c: 'Write to jo@corp.test, second floor',
    });

    expect(await run('--anonymize-everything', '--json')).toBeUndefined();
    const { result } = JSON.parse(stdout) as {
      result?: { textsCut?: Record<string, Record<string, number>> };
    };
    expect(result?.textsCut).toEqual({ Contact: { Desk__c: 1 } });

    printed.length = 0;
    expect(await run('--anonymize-everything')).toBeUndefined();
    expect(printed.join('\n')).toContain(
      'text cut to the length of its field, its end left out: Contact.Desk__c (1 record(s)): an ' +
        'org refuses a longer one',
    );
  });

  it('makes up the numbers of a person a Number field holds in the mode everything, names them, and leaves those that count or cost', async () => {
    const fields = [...PERSONAL_NUMBERS, ...LOOK_ALIKES, ...COMPUTED_NUMBERS];
    withOrgs([{ name: 'LastName' }, ...fields.map((field) => ({ ...field }))], {
      LastName: 'Quenneville',
      ...rowOf(fields),
    });

    expect(await run('--anonymize-everything', '--json')).toBeUndefined();

    const [sent] = orgs.TGT.created;
    for (const { name, value } of PERSONAL_NUMBERS) {
      expect(typeof sent?.[name], name).toBe('number');
      expect(sent?.[name], name).not.toBe(value);
    }
    for (const { name } of PHONE_NUMBERS) expect(isFictional(sent?.[name]), name).toBe(true);
    expect(sent).toMatchObject(rowOf(LOOK_ALIKES));
    for (const { name } of COMPUTED_NUMBERS) expect(sent, name).not.toHaveProperty(name);
    const { anonymizedFields } = JSON.parse(stdout) as {
      anonymizedFields?: Record<string, string[]>;
    };
    expect(new Set(anonymizedFields?.Contact)).toEqual(
      new Set(['LastName', ...PERSONAL_NUMBERS.map((field) => field.name)]),
    );
    for (const { value } of PERSONAL_NUMBERS) expect(stdout).not.toContain(String(value));

    // The mode standard replaces what it did.
    orgs.TGT.created.length = 0;
    expect(await run('--json')).toBeUndefined();
    expect(orgs.TGT.created[0]).toMatchObject(rowOf(LOOK_ALIKES));
    expect(orgs.TGT.created[0]).toMatchObject(rowOf(PHONE_NUMBERS));
  });

  it('writes a mobile the upsert finds its records by as read, and names it', async () => {
    const mobile = numberField('Mobile__c', 33_612_345_678, { externalId: true, unique: true });
    withOrgs([{ name: 'LastName' }, { ...mobile }], { LastName: 'Doe', Mobile__c: mobile.value });

    expect(await run('--anonymize-everything', '--json')).toBeUndefined();

    expect(orgs.TGT.upserted[0]).toMatchObject({
      field: 'Mobile__c',
      records: [{ Mobile__c: 33_612_345_678 }],
    });
    expect(JSON.parse(stdout)).toMatchObject({ keysAsRead: { Contact: ['Mobile__c'] } });
  });

  it('upserts a row whose External ID is the number 0 by that 0', async () => {
    withOrgs([{ name: 'Rank__c', type: 'double', externalId: true, unique: true }], {
      Rank__c: 0,
    });

    expect(await run('--json')).toBeUndefined();

    expect(orgs.TGT.upserted[0]?.field).toBe('Rank__c');
    const sent = JSON.parse(JSON.stringify(orgs.TGT.upserted[0]?.records)) as FakeRow[];
    expect(sent[0]).toMatchObject({ Rank__c: 0 });
  });

  it('prices the read of the rows the target holds that comes before the upsert', async () => {
    // Sent and left out of the price: each page of an object with a field
    // only an insert sets asks the target which of its keys it holds.
    const key = { name: 'Legacy_Id__c', externalId: true, unique: true };
    const estimates: number[] = [];
    // The first, whose records the runs after it read the dates of, is not compared.
    for (const updateable of [true, true, false]) {
      stdout = '';
      withOrgs([key, { name: 'Opened_On__c', updateable }], {
        Legacy_Id__c: 'L-1',
        Opened_On__c: 'a day',
      });
      expect(await run('--json')).toBeUndefined();
      const { apiRequests } = JSON.parse(stdout) as {
        apiRequests: { target: { estimate: number } };
      };
      estimates.push(apiRequests.target.estimate);
    }

    expect(estimates[2]).toBe(estimates[1] + 1);
  });

  describe('of the objects a clone adds of itself', () => {
    const DEAL = '006000000000001AAA';
    const lookup = (name: string, to: string, more: Record<string, unknown> = {}): Field => ({
      name,
      type: 'reference',
      referenceTo: [to],
      ...more,
    });
    const DESCRIBES = {
      Opportunity: describedAs(
        'Opportunity',
        '006',
        [{ name: 'Name' }, lookup('Pricebook2Id', 'Pricebook2')],
        [
          {
            childSObject: 'OpportunityLineItem',
            field: 'OpportunityId',
            relationshipName: 'OpportunityLineItems',
            cascadeDelete: true,
          },
        ],
      ),
      OpportunityLineItem: describedAs('OpportunityLineItem', '00k', [
        lookup('OpportunityId', 'Opportunity', { nillable: false }),
        lookup('PricebookEntryId', 'PricebookEntry'),
      ]),
      PricebookEntry: describedAs('PricebookEntry', '01u', [
        lookup('Pricebook2Id', 'Pricebook2', { nillable: false }),
        lookup('Product2Id', 'Product2', { nillable: false }),
      ]),
      Product2: describedAs('Product2', '01t', [
        { name: 'Name' },
        { name: 'Legacy_Id__c', externalId: true, unique: true },
      ]),
      Pricebook2: describedAs('Pricebook2', '01s', [
        { name: 'Name' },
        { name: 'IsStandard', type: 'boolean', createable: false },
      ]),
    };
    const rows: Record<string, FakeRow[]> = {
      Opportunity: [{ Id: DEAL, Name: 'Deal', Pricebook2Id: '01s000000000001AAA' }],
      OpportunityLineItem: [
        {
          Id: '00k000000000001AAA',
          OpportunityId: DEAL,
          PricebookEntryId: '01u000000000001AAA',
        },
      ],
      PricebookEntry: [
        {
          Id: '01u000000000001AAA',
          Pricebook2Id: '01s000000000001AAA',
          Product2Id: '01t000000000001AAA',
        },
      ],
      Product2: [{ Id: '01t000000000001AAA', Name: 'Product', Legacy_Id__c: 'P-1' }],
      Pricebook2: [{ Id: '01s000000000001AAA', Name: 'Standard', IsStandard: true }],
    };

    it('names the key of the products a line brings, and counts them apart in a dry run’s summary', async () => {
      signInTo(fakeOrg(DESCRIBES, rows), fakeOrg(DESCRIBES, { Pricebook2: rows.Pricebook2 }));

      expect(await clone(DEAL, '--depth', 'direct', '--dry-run')).toBeUndefined();

      const said = printed.findIndex((line) =>
        line.startsWith('upsert keys of the objects the clone adds: --upsert matches'),
      );
      expect(printed[said + 1]).toBe('  Product2.Legacy_Id__c');
      expect(said).toBeLessThan(printed.findIndex((line) => line.startsWith('write gate:')));
      // It ended on the four of them inserted, and the run writes over the product the target holds.
      expect(printed).toContain(
        'would be upserted (inserted, or updated where the target holds the value): 1, ' +
          'would be inserted: 3 (dry run, nothing written)',
      );
    });

    it('names to a job the key of theirs written neutralized, and in its count those that go by a key', async () => {
      const mailed = {
        ...DESCRIBES,
        Product2: describedAs('Product2', '01t', [
          { name: 'Name' },
          { name: 'Login_Email__c', type: 'email', externalId: true, unique: true },
        ]),
      };
      const products = [{ Id: '01t000000000001AAA', Name: 'P', Login_Email__c: 'p@example.com' }];
      signInTo(
        fakeOrg(mailed, { ...rows, Product2: products }),
        fakeOrg(mailed, { Pricebook2: rows.Pricebook2 }),
      );

      expect(await clone(DEAL, '--depth', 'direct', '--dry-run', '--json')).toBeUndefined();

      const document = JSON.parse(stdout) as Record<string, unknown>;
      expect(document.neutralizedUpsertKeys).toEqual([
        { objectApiName: 'Product2', field: 'Login_Email__c', kind: 'email' },
      ]);
      expect(document.result).toMatchObject({ wouldInsertCount: 4, wouldUpsertCount: 1 });
    });
  });
});
