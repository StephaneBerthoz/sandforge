import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Connection, DescribeSObjectResult } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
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

/** Contact as a fake org describes it, every field createable and text unless told. */
function contact(fields: Field[]): DescribeSObjectResult {
  return {
    name: 'Contact',
    keyPrefix: '003',
    createable: true,
    recordTypeInfos: [],
    childRelationships: [],
    fields: [{ name: 'Id', type: 'id', createable: false, nillable: false }, ...fields]
      .map((f) => ({ type: 'string', createable: true, nillable: true, ...f }))
      .map((f) => ({ referenceTo: [], relationshipName: null, cascadeDelete: false, ...f })),
  } as unknown as DescribeSObjectResult;
}

/** The contact's social security number, an External ID the org holds unique. */
const SSN_FIELD: Field = { name: 'Customer_SSN__c', length: 11, externalId: true, unique: true };

/** A sandbox holding the contact above, running nothing; what it is sent to upsert or create is kept. */
function fakeOrg(fields: Field[], row: FakeRow) {
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const rows: Record<string, FakeRow[]> = { Contact: [row] };
  const upserted: Array<{ field: string; records: Array<Record<string, unknown>> }> = [];
  const created: Array<Record<string, unknown>> = [];
  const conn = {
    sobject: () => ({
      describe: async () => contact(fields),
      create: async (records: Array<Record<string, unknown>>) =>
        records.map((record, i) => {
          created.push({ ...record });
          return { id: `00300000000090${i}AAA`, success: true, errors: [] };
        }),
      upsert: async (records: Array<Record<string, unknown>>, field: string) => {
        upserted.push({ field, records: records.map((r) => ({ ...r })) });
        return records.map((_, i) => ({
          id: `00300000000080${i}AAA`,
          success: true,
          created: true,
          errors: [],
        }));
      },
    }),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    describeGlobal: async () => ({ sobjects: [{ name: 'Contact', keyPrefix: '003' }] }),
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
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async () => ({}),
    metadata: { read: async () => [] },
  };
  return { conn: conn as unknown as Connection, upserted, created };
}

describe('sandforge-clone, a personal External ID under --anonymize --upsert', () => {
  let printed: string[];
  let stdout: string;
  let orgs: Record<'SRC' | 'TGT', ReturnType<typeof fakeOrg>>;

  /** Both orgs with the contact's `fields`, the source's row holding `row`. */
  function withOrgs(fields: Field[], row: FakeRow): void {
    orgs = {
      SRC: fakeOrg(fields, { Id: CONTACT, ...row }),
      TGT: fakeOrg(fields, { Id: '003000000000009AAA' }),
    };
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as 'SRC' | 'TGT'].conn);
  }

  /** Run the command; the exit code it stopped on, if it stopped on one. */
  async function run(...extra: string[]): Promise<number | undefined> {
    try {
      await main([
        'node',
        'sandforge-clone.ts',
        '--record',
        CONTACT,
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--skip-preflight',
        '--anonymize',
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
      'anonymize: Contact.Customer_SSN__c: personal, written as read on the rows --upsert ' +
        'matches the records of TGT by it — when no External ID that is not personal matches them —, ' +
        'anonymized on the rest',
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

  it('prices the read of the rows the target holds that comes before the upsert', async () => {
    // Sent and left out of the price: each page of an object with a field
    // only an insert sets asks the target which of its keys it holds.
    const key = { name: 'Legacy_Id__c', externalId: true, unique: true };
    const estimates: number[] = [];
    for (const updateable of [true, false]) {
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

    expect(estimates[1]).toBe(estimates[0] + 1);
  });
});
